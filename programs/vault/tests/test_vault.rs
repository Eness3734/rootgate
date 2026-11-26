use {
    anchor_lang::{
        prelude::{Clock, Pubkey},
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
/// Always uses a fresh blockhash so that repeating the same instruction is a new
/// transaction instead of being rejected as AlreadyProcessed.
fn send(svm: &mut LiteSVM, ix: Instruction, signers: &[&Keypair]) -> TransactionResult {
    svm.expire_blockhash();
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

// ---------- owner-only settings ----------

fn ix_owner_only(signer: &Pubkey, vault_config: Pubkey, data: Vec<u8>) -> Instruction {
    Instruction::new_with_bytes(
        vault::id(),
        &data,
        vault::accounts::OwnerOnly {
            owner: *signer,
            vault_config,
        }
        .to_account_metas(None),
    )
}

fn ix_add_allowed(signer: &Pubkey, vault_config: Pubkey, address: Pubkey) -> Instruction {
    ix_owner_only(signer, vault_config, vault::instruction::AddAllowed { address }.data())
}

fn ix_remove_allowed(signer: &Pubkey, vault_config: Pubkey, address: Pubkey) -> Instruction {
    ix_owner_only(signer, vault_config, vault::instruction::RemoveAllowed { address }.data())
}

fn ix_set_paused(signer: &Pubkey, vault_config: Pubkey, paused: bool) -> Instruction {
    ix_owner_only(signer, vault_config, vault::instruction::SetPaused { paused }.data())
}

fn allowlist(svm: &LiteSVM, vault_config: &Pubkey) -> Vec<Pubkey> {
    read::<VaultConfig>(svm, vault_config).allowlist
}

#[test]
fn add_allowed_adds_and_ignores_duplicate() {
    let (mut svm, owner) = setup();
    let (vault_config, _) = init_default(&mut svm, &owner);
    let shop = Pubkey::new_unique();

    send(&mut svm, ix_add_allowed(&owner.pubkey(), vault_config, shop), &[&owner])
        .expect("first add succeeds");
    assert_eq!(allowlist(&svm, &vault_config), vec![shop]);

    svm.expire_blockhash();
    send(&mut svm, ix_add_allowed(&owner.pubkey(), vault_config, shop), &[&owner])
        .expect("duplicate add is a no-op, not an error");
    assert_eq!(allowlist(&svm, &vault_config), vec![shop]);
}

#[test]
fn add_allowed_full_fails() {
    let (mut svm, owner) = setup();
    let (vault_config, _) = init_default(&mut svm, &owner);
    for _ in 0..vault::constants::MAX_ALLOWLIST {
        send(
            &mut svm,
            ix_add_allowed(&owner.pubkey(), vault_config, Pubkey::new_unique()),
            &[&owner],
        )
        .expect("add within capacity succeeds");
    }
    let full = allowlist(&svm, &vault_config);
    assert_eq!(full.len(), vault::constants::MAX_ALLOWLIST);

    let code = custom_error(send(
        &mut svm,
        ix_add_allowed(&owner.pubkey(), vault_config, Pubkey::new_unique()),
        &[&owner],
    ));
    assert_eq!(code, vault_err(VaultError::AllowlistFull));

    // Re-adding an address that is already listed stays a no-op even when full.
    send(&mut svm, ix_add_allowed(&owner.pubkey(), vault_config, full[0]), &[&owner])
        .expect("duplicate add on a full list is a no-op");
    assert_eq!(allowlist(&svm, &vault_config), full);
}

#[test]
fn remove_allowed_removes() {
    let (mut svm, owner) = setup();
    let (vault_config, _) = init_default(&mut svm, &owner);
    let (a, b) = (Pubkey::new_unique(), Pubkey::new_unique());
    send(&mut svm, ix_add_allowed(&owner.pubkey(), vault_config, a), &[&owner]).unwrap();
    send(&mut svm, ix_add_allowed(&owner.pubkey(), vault_config, b), &[&owner]).unwrap();

    send(&mut svm, ix_remove_allowed(&owner.pubkey(), vault_config, a), &[&owner])
        .expect("remove succeeds");
    assert_eq!(allowlist(&svm, &vault_config), vec![b]);

    svm.expire_blockhash();
    send(&mut svm, ix_remove_allowed(&owner.pubkey(), vault_config, a), &[&owner])
        .expect("removing a missing address is a no-op");
    assert_eq!(allowlist(&svm, &vault_config), vec![b]);
}

#[test]
fn agent_cannot_add_allowed() {
    let (mut svm, owner) = setup();
    let agent = Keypair::new();
    svm.airdrop(&agent.pubkey(), LAMPORTS_PER_SOL).unwrap();
    let ix = ix_initialize(
        &owner.pubkey(),
        agent.pubkey(),
        Pubkey::new_unique(),
        PER_TX_LIMIT,
        DAILY_LIMIT,
    );
    send(&mut svm, ix, &[&owner]).unwrap();
    let (vault_config, _) = pdas(&owner.pubkey());

    // The agent tries to allowlist an attacker address on the owner's vault.
    let attacker_addr = Pubkey::new_unique();
    let code = custom_error(send(
        &mut svm,
        ix_add_allowed(&agent.pubkey(), vault_config, attacker_addr),
        &[&agent],
    ));
    assert_eq!(code, anchor_lang::error::ErrorCode::ConstraintSeeds as u32);
    assert!(allowlist(&svm, &vault_config).is_empty());
}

// ---------- pay ----------

const PAY: u64 = LAMPORTS_PER_SOL / 20; // 0.05 SOL

/// A vault with known agent and firewall keys and 2 SOL in the treasury.
struct Vault {
    svm: LiteSVM,
    owner: Keypair,
    agent: Keypair,
    firewall: Keypair,
    vault_config: Pubkey,
    treasury: Pubkey,
}

fn setup_vault_with(deposit: u64) -> Vault {
    let (mut svm, owner) = setup();
    let agent = Keypair::new();
    let firewall = Keypair::new();
    svm.airdrop(&agent.pubkey(), LAMPORTS_PER_SOL).unwrap();
    let ix = ix_initialize(
        &owner.pubkey(),
        agent.pubkey(),
        firewall.pubkey(),
        PER_TX_LIMIT,
        DAILY_LIMIT,
    );
    send(&mut svm, ix, &[&owner]).expect("initialize succeeds");
    let (vault_config, treasury) = pdas(&owner.pubkey());
    send(&mut svm, ix_deposit(&owner.pubkey(), vault_config, treasury, deposit), &[&owner])
        .expect("deposit succeeds");
    Vault { svm, owner, agent, firewall, vault_config, treasury }
}

fn setup_vault() -> Vault {
    setup_vault_with(2 * LAMPORTS_PER_SOL)
}

impl Vault {
    fn ix_pay(&self, agent: &Pubkey, recipient: Pubkey, cosigner: Option<Pubkey>, amount: u64) -> Instruction {
        Instruction::new_with_bytes(
            vault::id(),
            &vault::instruction::Pay { amount }.data(),
            vault::accounts::Pay {
                vault_config: self.vault_config,
                treasury: self.treasury,
                agent: *agent,
                recipient,
                cosigner,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        )
    }

    /// Agent pays `recipient` without a co-signature.
    fn pay(&mut self, recipient: Pubkey, amount: u64) -> TransactionResult {
        let ix = self.ix_pay(&self.agent.pubkey(), recipient, None, amount);
        let agent = self.agent.insecure_clone();
        send(&mut self.svm, ix, &[&agent])
    }

    fn allow(&mut self, address: Pubkey) {
        let ix = ix_add_allowed(&self.owner.pubkey(), self.vault_config, address);
        let owner = self.owner.insecure_clone();
        send(&mut self.svm, ix, &[&owner]).expect("add_allowed succeeds");
    }

    fn set_paused(&mut self, paused: bool) {
        let ix = ix_set_paused(&self.owner.pubkey(), self.vault_config, paused);
        let owner = self.owner.insecure_clone();
        send(&mut self.svm, ix, &[&owner]).expect("set_paused succeeds");
    }

    fn balance(&self, address: &Pubkey) -> u64 {
        self.svm.get_balance(address).unwrap_or(0)
    }

    fn config(&self) -> VaultConfig {
        read(&self.svm, &self.vault_config)
    }
}

/// Asserts `res` failed with `expected` and that no SOL left the treasury.
fn assert_rejected(v: &Vault, res: TransactionResult, expected: VaultError, treasury_before: u64) {
    assert_eq!(custom_error(res), vault_err(expected));
    assert_eq!(v.balance(&v.treasury), treasury_before, "treasury unchanged");
}

#[test]
fn set_paused_toggles() {
    let mut v = setup_vault();
    let shop = Pubkey::new_unique();
    v.allow(shop);

    v.set_paused(true);
    assert!(v.config().paused);
    let before = v.balance(&v.treasury);
    let res = v.pay(shop, PAY);
    assert_rejected(&v, res, VaultError::Paused, before);

    v.set_paused(false);
    assert!(!v.config().paused);
    v.pay(shop, PAY).expect("payment works again after unpausing");
    assert_eq!(v.balance(&shop), PAY);
}

#[test]
fn pay_to_allowlisted_succeeds() {
    let mut v = setup_vault();
    let shop = Pubkey::new_unique();
    v.allow(shop);
    let treasury_before = v.balance(&v.treasury);

    v.pay(shop, PAY).expect("allowlisted payment succeeds without co-signature");

    assert_eq!(v.balance(&shop), PAY);
    assert_eq!(v.balance(&v.treasury), treasury_before - PAY);
    assert_eq!(v.config().spent_today, PAY);
}

#[test]
fn pay_paused_fails() {
    let mut v = setup_vault();
    let shop = Pubkey::new_unique();
    v.allow(shop);
    v.set_paused(true);
    let before = v.balance(&v.treasury);
    let res = v.pay(shop, PAY);
    assert_rejected(&v, res, VaultError::Paused, before);
}

#[test]
fn pay_checks_paused_before_agent() {
    let mut v = setup_vault();
    v.set_paused(true);
    let intruder = Keypair::new();
    v.svm.airdrop(&intruder.pubkey(), LAMPORTS_PER_SOL).unwrap();
    let before = v.balance(&v.treasury);

    // Both rules are broken; CLAUDE.md order says Paused is reported first.
    let ix = v.ix_pay(&intruder.pubkey(), Pubkey::new_unique(), None, PAY);
    let res = send(&mut v.svm, ix, &[&intruder]);
    assert_rejected(&v, res, VaultError::Paused, before);
}

#[test]
fn pay_wrong_agent_fails() {
    let mut v = setup_vault();
    let shop = Pubkey::new_unique();
    v.allow(shop);
    let intruder = Keypair::new();
    v.svm.airdrop(&intruder.pubkey(), LAMPORTS_PER_SOL).unwrap();
    let before = v.balance(&v.treasury);

    let ix = v.ix_pay(&intruder.pubkey(), shop, None, PAY);
    let res = send(&mut v.svm, ix, &[&intruder]);
    assert_rejected(&v, res, VaultError::NotAgent, before);
}

#[test]
fn pay_zero_fails() {
    let mut v = setup_vault();
    let shop = Pubkey::new_unique();
    v.allow(shop);
    let before = v.balance(&v.treasury);
    let res = v.pay(shop, 0);
    assert_rejected(&v, res, VaultError::InvalidAmount, before);
}

#[test]
fn pay_over_tx_limit_fails() {
    let mut v = setup_vault();
    let shop = Pubkey::new_unique();
    v.allow(shop);
    let before = v.balance(&v.treasury);
    let res = v.pay(shop, PER_TX_LIMIT + 1);
    assert_rejected(&v, res, VaultError::OverTxLimit, before);
}

#[test]
fn pay_over_daily_limit_fails() {
    let mut v = setup_vault();
    let shop = Pubkey::new_unique();
    v.allow(shop);
    // 5 x 0.1 SOL fills the 0.5 SOL daily limit exactly.
    for _ in 0..(DAILY_LIMIT / PER_TX_LIMIT) {
        v.pay(shop, PER_TX_LIMIT).expect("payment within daily limit");
    }
    assert_eq!(v.config().spent_today, DAILY_LIMIT);

    let before = v.balance(&v.treasury);
    let res = v.pay(shop, 1);
    assert_rejected(&v, res, VaultError::OverDailyLimit, before);
}

#[test]
fn bypass_without_cosigner_fails() {
    // A prompt-injected agent tries to pay an attacker address directly.
    let mut v = setup_vault();
    let attacker = Pubkey::new_unique();
    let before = v.balance(&v.treasury);
    let res = v.pay(attacker, PAY);
    assert_rejected(&v, res, VaultError::CosignRequired, before);
    assert_eq!(v.balance(&attacker), 0);
}

#[test]
fn fake_cosigner_fails() {
    let mut v = setup_vault();
    let attacker = Keypair::new();
    let before = v.balance(&v.treasury);

    // The attacker co-signs with their own key.
    let ix = v.ix_pay(&v.agent.pubkey(), attacker.pubkey(), Some(attacker.pubkey()), PAY);
    let agent = v.agent.insecure_clone();
    let res = send(&mut v.svm, ix, &[&agent, &attacker]);
    assert_rejected(&v, res, VaultError::CosignRequired, before);
    assert_eq!(v.balance(&attacker.pubkey()), 0);
}

#[test]
fn cosigned_payment_to_unlisted_succeeds() {
    let mut v = setup_vault();
    let agent = v.agent.insecure_clone();

    // Co-signed by the firewall signer.
    let new_shop = Pubkey::new_unique();
    let firewall = v.firewall.insecure_clone();
    let ix = v.ix_pay(&agent.pubkey(), new_shop, Some(firewall.pubkey()), PAY);
    send(&mut v.svm, ix, &[&agent, &firewall]).expect("firewall co-signature accepted");
    assert_eq!(v.balance(&new_shop), PAY);

    // Co-signed by the owner.
    let other_shop = Pubkey::new_unique();
    let owner = v.owner.insecure_clone();
    let ix = v.ix_pay(&agent.pubkey(), other_shop, Some(owner.pubkey()), PAY);
    send(&mut v.svm, ix, &[&agent, &owner]).expect("owner co-signature accepted");
    assert_eq!(v.balance(&other_shop), PAY);

    assert_eq!(v.config().spent_today, 2 * PAY);
}

#[test]
fn daily_counter_resets_after_24h() {
    let mut v = setup_vault();
    let shop = Pubkey::new_unique();
    v.allow(shop);
    for _ in 0..(DAILY_LIMIT / PER_TX_LIMIT) {
        v.pay(shop, PER_TX_LIMIT).unwrap();
    }
    let res = v.pay(shop, PAY);
    assert_eq!(custom_error(res), vault_err(VaultError::OverDailyLimit));
    let old_day_start = v.config().day_start;

    // Move the chain clock forward by 24 hours.
    let mut clock: Clock = v.svm.get_sysvar();
    clock.unix_timestamp += vault::constants::SECONDS_PER_DAY;
    v.svm.set_sysvar(&clock);

    v.pay(shop, PAY).expect("new day, new budget");
    let config = v.config();
    assert_eq!(config.spent_today, PAY, "counter restarted from zero");
    assert_eq!(config.day_start, clock.unix_timestamp);
    assert!(config.day_start > old_day_start);
}

#[test]
fn pay_below_rent_fails() {
    // Treasury holds rent minimum + exactly PAY.
    let mut v = setup_vault_with(PAY);
    let shop = Pubkey::new_unique();
    v.allow(shop);
    let rent_floor = {
        let account = v.svm.get_account(&v.treasury).unwrap();
        v.svm.minimum_balance_for_rent_exemption(account.data.len())
    };
    assert_eq!(v.balance(&v.treasury), rent_floor + PAY);

    let before = v.balance(&v.treasury);
    let res = v.pay(shop, PAY + 1);
    assert_rejected(&v, res, VaultError::InsufficientFunds, before);

    v.pay(shop, PAY).expect("draining down to the rent floor is allowed");
    assert_eq!(v.balance(&v.treasury), rent_floor);
}

// ---------- owner tools: withdraw, update_config ----------

fn ix_withdraw(signer: &Pubkey, vault_config: Pubkey, treasury: Pubkey, amount: u64) -> Instruction {
    Instruction::new_with_bytes(
        vault::id(),
        &vault::instruction::Withdraw { amount }.data(),
        vault::accounts::Withdraw {
            owner: *signer,
            vault_config,
            treasury,
        }
        .to_account_metas(None),
    )
}

fn ix_update_config(
    signer: &Pubkey,
    vault_config: Pubkey,
    agent: Option<Pubkey>,
    firewall_signer: Option<Pubkey>,
    per_tx_limit: Option<u64>,
    daily_limit: Option<u64>,
) -> Instruction {
    ix_owner_only(
        signer,
        vault_config,
        vault::instruction::UpdateConfig { agent, firewall_signer, per_tx_limit, daily_limit }.data(),
    )
}

impl Vault {
    fn withdraw(&mut self, signer: &Keypair, amount: u64) -> TransactionResult {
        let ix = ix_withdraw(&signer.pubkey(), self.vault_config, self.treasury, amount);
        send(&mut self.svm, ix, &[signer])
    }

    fn update(&mut self, agent: Option<Pubkey>, firewall: Option<Pubkey>, per_tx: Option<u64>, daily: Option<u64>) -> TransactionResult {
        let ix = ix_update_config(&self.owner.pubkey(), self.vault_config, agent, firewall, per_tx, daily);
        let owner = self.owner.insecure_clone();
        send(&mut self.svm, ix, &[&owner])
    }

    fn rent_floor(&self) -> u64 {
        let account = self.svm.get_account(&self.treasury).unwrap();
        self.svm.minimum_balance_for_rent_exemption(account.data.len())
    }
}

#[test]
fn withdraw_moves_sol_to_owner() {
    let mut v = setup_vault();
    let owner = v.owner.insecure_clone();
    let (treasury_before, owner_before) = (v.balance(&v.treasury), v.balance(&owner.pubkey()));

    v.withdraw(&owner, LAMPORTS_PER_SOL / 2).expect("owner withdraws");
    assert_eq!(v.balance(&v.treasury), treasury_before - LAMPORTS_PER_SOL / 2);
    // Owner also paid the fee, so compare with a small tolerance.
    let gained = v.balance(&owner.pubkey()) - owner_before;
    assert!(gained > LAMPORTS_PER_SOL / 2 - 10_000 && gained <= LAMPORTS_PER_SOL / 2);
    // The agent's daily budget is untouched.
    assert_eq!(v.config().spent_today, 0);
}

#[test]
fn withdraw_works_while_paused() {
    let mut v = setup_vault();
    v.set_paused(true);
    let owner = v.owner.insecure_clone();
    let before = v.balance(&v.treasury);
    v.withdraw(&owner, PAY).expect("pausing stops the agent, not the owner");
    assert_eq!(v.balance(&v.treasury), before - PAY);
}

#[test]
fn withdraw_keeps_the_rent_floor() {
    let mut v = setup_vault();
    let owner = v.owner.insecure_clone();
    let all = v.balance(&v.treasury) - v.rent_floor();

    let before = v.balance(&v.treasury);
    let res = v.withdraw(&owner, all + 1);
    assert_rejected(&v, res, VaultError::InsufficientFunds, before);

    v.withdraw(&owner, all).expect("withdrawing down to the rent floor is allowed");
    assert_eq!(v.balance(&v.treasury), v.rent_floor());
}

#[test]
fn withdraw_zero_fails() {
    let mut v = setup_vault();
    let owner = v.owner.insecure_clone();
    let before = v.balance(&v.treasury);
    let res = v.withdraw(&owner, 0);
    assert_rejected(&v, res, VaultError::InvalidAmount, before);
}

#[test]
fn withdraw_by_agent_or_stranger_fails() {
    let mut v = setup_vault();
    let before = v.balance(&v.treasury);
    let agent = v.agent.insecure_clone();
    let stranger = Keypair::new();
    v.svm.airdrop(&stranger.pubkey(), LAMPORTS_PER_SOL).unwrap();
    for signer in [&agent, &stranger] {
        let code = custom_error(v.withdraw(signer, PAY));
        assert_eq!(code, anchor_lang::error::ErrorCode::ConstraintSeeds as u32);
    }
    assert_eq!(v.balance(&v.treasury), before);
}

#[test]
fn update_config_rotates_the_agent() {
    let mut v = setup_vault();
    let shop = Pubkey::new_unique();
    v.allow(shop);
    let new_agent = Keypair::new();
    v.svm.airdrop(&new_agent.pubkey(), LAMPORTS_PER_SOL).unwrap();

    v.update(Some(new_agent.pubkey()), None, None, None).expect("owner rotates the agent");
    let c = v.config();
    assert_eq!(c.agent, new_agent.pubkey());
    assert_eq!((c.per_tx_limit, c.daily_limit), (PER_TX_LIMIT, DAILY_LIMIT), "limits unchanged");

    let before = v.balance(&v.treasury);
    let res = v.pay(shop, PAY); // old agent key
    assert_rejected(&v, res, VaultError::NotAgent, before);

    let ix = v.ix_pay(&new_agent.pubkey(), shop, None, PAY);
    send(&mut v.svm, ix, &[&new_agent]).expect("new agent can pay");
}

#[test]
fn update_config_rotates_the_firewall_signer() {
    let mut v = setup_vault();
    let new_firewall = Keypair::new();
    v.update(None, Some(new_firewall.pubkey()), None, None).unwrap();
    let agent = v.agent.insecure_clone();
    let old_firewall = v.firewall.insecure_clone();
    let unlisted = Pubkey::new_unique();

    let before = v.balance(&v.treasury);
    let ix = v.ix_pay(&agent.pubkey(), unlisted, Some(old_firewall.pubkey()), PAY);
    let res = send(&mut v.svm, ix, &[&agent, &old_firewall]);
    assert_rejected(&v, res, VaultError::CosignRequired, before);

    let ix = v.ix_pay(&agent.pubkey(), unlisted, Some(new_firewall.pubkey()), PAY);
    send(&mut v.svm, ix, &[&agent, &new_firewall]).expect("new firewall co-signature accepted");
}

#[test]
fn update_config_changes_limits_and_keeps_the_check() {
    let mut v = setup_vault();
    v.update(None, None, Some(LAMPORTS_PER_SOL / 5), Some(LAMPORTS_PER_SOL)).expect("raise limits");
    let c = v.config();
    assert_eq!((c.per_tx_limit, c.daily_limit), (LAMPORTS_PER_SOL / 5, LAMPORTS_PER_SOL));

    // per_tx > daily (only one side changed), zero per_tx, zero daily → InvalidLimits.
    for (per_tx, daily) in [(Some(2 * LAMPORTS_PER_SOL), None), (Some(0), None), (None, Some(0))] {
        let code = custom_error(v.update(None, None, per_tx, daily));
        assert_eq!(code, vault_err(VaultError::InvalidLimits), "{per_tx:?}/{daily:?}");
    }
    let c = v.config();
    assert_eq!((c.per_tx_limit, c.daily_limit), (LAMPORTS_PER_SOL / 5, LAMPORTS_PER_SOL), "unchanged after failures");
}

#[test]
fn update_config_by_agent_fails() {
    let mut v = setup_vault();
    let agent = v.agent.insecure_clone();
    let ix = ix_update_config(&agent.pubkey(), v.vault_config, Some(agent.pubkey()), None, Some(u64::MAX), Some(u64::MAX));
    let code = custom_error(send(&mut v.svm, ix, &[&agent]));
    assert_eq!(code, anchor_lang::error::ErrorCode::ConstraintSeeds as u32);
    assert_eq!(v.config().per_tx_limit, PER_TX_LIMIT);
}

#[test]
fn owner_only_instructions_reject_the_agent() {
    // set_paused and remove_allowed share OwnerOnly with add_allowed; check them too.
    let mut v = setup_vault();
    let shop = Pubkey::new_unique();
    v.allow(shop);
    let agent = v.agent.insecure_clone();
    for ix in [
        ix_set_paused(&agent.pubkey(), v.vault_config, true),
        ix_remove_allowed(&agent.pubkey(), v.vault_config, shop),
    ] {
        let code = custom_error(send(&mut v.svm, ix, &[&agent]));
        assert_eq!(code, anchor_lang::error::ErrorCode::ConstraintSeeds as u32);
    }
    assert!(!v.config().paused);
    assert_eq!(allowlist(&v.svm, &v.vault_config), vec![shop]);
}

#[test]
fn pay_to_the_treasury_itself_fails() {
    let mut v = setup_vault();
    let treasury = v.treasury;
    v.allow(treasury);
    let before = v.balance(&treasury);
    let res = v.pay(treasury, PAY);
    assert_rejected(&v, res, VaultError::InvalidRecipient, before);
    assert_eq!(v.config().spent_today, 0, "daily budget not burned");
}
