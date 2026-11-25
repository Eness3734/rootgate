use {
    anchor_lang::{
        prelude::Pubkey,
        solana_program::{instruction::Instruction, system_program},
        AccountDeserialize, InstructionData, ToAccountMetas,
    },
    litesvm::{types::TransactionResult, LiteSVM},
    solana_instruction_error::InstructionError,
    solana_keypair::Keypair,
    solana_message::{Message, VersionedMessage},
    solana_signer::Signer,
    solana_transaction::versioned::VersionedTransaction,
    solana_transaction_error::TransactionError,
    vault::{
        constants::{TREASURY_SEED, VAULT_SEED},
        error::VaultError,
        state::{Treasury, VaultConfig},
    },
};

const LAMPORTS_PER_SOL: u64 = 1_000_000_000;
const PER_TX_LIMIT: u64 = LAMPORTS_PER_SOL / 10; // 0.1 SOL
const DAILY_LIMIT: u64 = LAMPORTS_PER_SOL / 2; // 0.5 SOL

// ---------- helpers ----------

/// Fresh in-memory chain with the vault program loaded and a funded owner.
fn setup() -> (LiteSVM, Keypair) {
    let mut svm = LiteSVM::new();
    let bytes = include_bytes!(concat!(
        env!("CARGO_TARGET_TMPDIR"),
        "/../deploy/vault.so"
    ));
    svm.add_program(vault::id(), bytes).unwrap();
    let owner = Keypair::new();
    svm.airdrop(&owner.pubkey(), 10 * LAMPORTS_PER_SOL).unwrap();
    (svm, owner)
}

/// Derives (vault_config, treasury) PDAs for an owner.
fn pdas(owner: &Pubkey) -> (Pubkey, Pubkey) {
    let (vault_config, _) =
        Pubkey::find_program_address(&[VAULT_SEED, owner.as_ref()], &vault::id());
    let (treasury, _) =
        Pubkey::find_program_address(&[TREASURY_SEED, vault_config.as_ref()], &vault::id());
    (vault_config, treasury)
}

fn ix_initialize(
    owner: &Pubkey,
    agent: Pubkey,
    firewall_signer: Pubkey,
    per_tx_limit: u64,
    daily_limit: u64,
) -> Instruction {
    let (vault_config, treasury) = pdas(owner);
    Instruction::new_with_bytes(
        vault::id(),
        &vault::instruction::Initialize {
            agent,
            firewall_signer,
            per_tx_limit,
            daily_limit,
        }
        .data(),
        vault::accounts::Initialize {
            owner: *owner,
            vault_config,
            treasury,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    )
}

/// Signs with `signers` (first one pays fees) and sends.
fn send(svm: &mut LiteSVM, ix: Instruction, signers: &[&Keypair]) -> TransactionResult {
    let blockhash = svm.latest_blockhash();
    let msg = Message::new_with_blockhash(&[ix], Some(&signers[0].pubkey()), &blockhash);
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers).unwrap();
    svm.send_transaction(tx)
}

/// Extracts the custom error code from a failed transaction.
fn custom_error(res: TransactionResult) -> u32 {
    match res.expect_err("transaction should fail").err {
        TransactionError::InstructionError(_, InstructionError::Custom(code)) => code,
        other => panic!("expected a custom error, got {other:?}"),
    }
}

/// Anchor numbers `#[error_code]` variants starting at 6000.
fn vault_err(e: VaultError) -> u32 {
    6000 + e as u32
}

fn read<T: AccountDeserialize>(svm: &LiteSVM, address: &Pubkey) -> T {
    let account = svm.get_account(address).expect("account exists");
    T::try_deserialize(&mut account.data.as_slice()).unwrap()
}

fn init_default(svm: &mut LiteSVM, owner: &Keypair) -> (Pubkey, Pubkey) {
    let ix = ix_initialize(
        &owner.pubkey(),
        Pubkey::new_unique(),
        Pubkey::new_unique(),
        PER_TX_LIMIT,
        DAILY_LIMIT,
    );
    send(svm, ix, &[owner]).expect("initialize succeeds");
    pdas(&owner.pubkey())
}

// ---------- initialize ----------

#[test]
fn initialize_works() {
    let (mut svm, owner) = setup();
    let agent = Pubkey::new_unique();
    let firewall_signer = Pubkey::new_unique();
    let ix = ix_initialize(&owner.pubkey(), agent, firewall_signer, PER_TX_LIMIT, DAILY_LIMIT);
    send(&mut svm, ix, &[&owner]).expect("initialize succeeds");

    let (vault_config, treasury) = pdas(&owner.pubkey());
    let (_, config_bump) =
        Pubkey::find_program_address(&[VAULT_SEED, owner.pubkey().as_ref()], &vault::id());
    let (_, treasury_bump) =
        Pubkey::find_program_address(&[TREASURY_SEED, vault_config.as_ref()], &vault::id());

    let config: VaultConfig = read(&svm, &vault_config);
    assert_eq!(config.owner, owner.pubkey());
    assert_eq!(config.agent, agent);
    assert_eq!(config.firewall_signer, firewall_signer);
    assert_eq!(config.per_tx_limit, PER_TX_LIMIT);
    assert_eq!(config.daily_limit, DAILY_LIMIT);
    assert_eq!(config.spent_today, 0);
    assert!(!config.paused);
    assert!(config.allowlist.is_empty());
    assert_eq!(config.bump, config_bump);

    let t: Treasury = read(&svm, &treasury);
    assert_eq!(t.bump, treasury_bump);
    let account = svm.get_account(&treasury).unwrap();
    assert_eq!(account.owner, vault::id(), "treasury is owned by the program");
    assert_eq!(
        account.lamports,
        svm.minimum_balance_for_rent_exemption(account.data.len()),
        "treasury starts with exactly the rent-exempt minimum"
    );
}

#[test]
fn initialize_twice_fails() {
    let (mut svm, owner) = setup();
    init_default(&mut svm, &owner);

    // Without a new blockhash the second tx would be byte-identical and be
    // rejected as AlreadyProcessed, so the test would pass for the wrong reason.
    svm.expire_blockhash();
    let ix = ix_initialize(
        &owner.pubkey(),
        Pubkey::new_unique(),
        Pubkey::new_unique(),
        PER_TX_LIMIT,
        DAILY_LIMIT,
    );
    let failed = send(&mut svm, ix, &[&owner]).expect_err("second initialize must fail");
    assert!(
        !matches!(failed.err, TransactionError::AlreadyProcessed),
        "must fail because the account exists, not as a duplicate tx"
    );
    assert!(
        failed.meta.logs.iter().any(|l| l.contains("already in use")),
        "expected 'already in use' in logs: {:#?}",
        failed.meta.logs
    );
}

#[test]
fn initialize_rejects_bad_limits() {
    let (mut svm, owner) = setup();
    let cases = [
        (DAILY_LIMIT + 1, DAILY_LIMIT), // per_tx > daily
        (0, DAILY_LIMIT),               // zero per_tx
        (PER_TX_LIMIT, 0),              // zero daily
    ];
    for (per_tx, daily) in cases {
        svm.expire_blockhash();
        let ix = ix_initialize(
            &owner.pubkey(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            per_tx,
            daily,
        );
        let code = custom_error(send(&mut svm, ix, &[&owner]));
        assert_eq!(code, vault_err(VaultError::InvalidLimits), "case {per_tx}/{daily}");
    }
}

// ---------- deposit ----------

fn ix_deposit(signer: &Pubkey, vault_config: Pubkey, treasury: Pubkey, amount: u64) -> Instruction {
    Instruction::new_with_bytes(
        vault::id(),
        &vault::instruction::Deposit { amount }.data(),
        vault::accounts::Deposit {
            owner: *signer,
            vault_config,
            treasury,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    )
}

#[test]
fn deposit_updates_treasury_balance() {
    let (mut svm, owner) = setup();
    let (vault_config, treasury) = init_default(&mut svm, &owner);
    let start = svm.get_balance(&treasury).unwrap();

    let first = LAMPORTS_PER_SOL; // 1 SOL
    send(&mut svm, ix_deposit(&owner.pubkey(), vault_config, treasury, first), &[&owner])
        .expect("deposit succeeds");
    assert_eq!(svm.get_balance(&treasury).unwrap(), start + first);

    svm.expire_blockhash();
    let second = 250_000_000; // 0.25 SOL
    send(&mut svm, ix_deposit(&owner.pubkey(), vault_config, treasury, second), &[&owner])
        .expect("second deposit succeeds");
    assert_eq!(svm.get_balance(&treasury).unwrap(), start + first + second);

    // Treasury data is untouched by deposits.
    let t: Treasury = read(&svm, &treasury);
    let (_, bump) =
        Pubkey::find_program_address(&[TREASURY_SEED, vault_config.as_ref()], &vault::id());
    assert_eq!(t.bump, bump);
}

#[test]
fn deposit_by_non_owner_fails() {
    let (mut svm, owner) = setup();
    let (vault_config, treasury) = init_default(&mut svm, &owner);
    let before = svm.get_balance(&treasury).unwrap();

    let attacker = Keypair::new();
    svm.airdrop(&attacker.pubkey(), 2 * LAMPORTS_PER_SOL).unwrap();
    // Attacker passes the real owner's vault accounts but signs as themselves.
    let ix = ix_deposit(&attacker.pubkey(), vault_config, treasury, LAMPORTS_PER_SOL);
    let code = custom_error(send(&mut svm, ix, &[&attacker]));
    assert_eq!(
        code,
        anchor_lang::error::ErrorCode::ConstraintSeeds as u32,
        "seeds [\"vault\", attacker] do not derive the owner's vault_config"
    );
    assert_eq!(svm.get_balance(&treasury).unwrap(), before);
}

#[test]
fn deposit_zero_fails() {
    let (mut svm, owner) = setup();
    let (vault_config, treasury) = init_default(&mut svm, &owner);
    let code = custom_error(send(
        &mut svm,
        ix_deposit(&owner.pubkey(), vault_config, treasury, 0),
        &[&owner],
    ));
    assert_eq!(code, vault_err(VaultError::InvalidAmount));
}
