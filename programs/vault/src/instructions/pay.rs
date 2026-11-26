use anchor_lang::prelude::*;

use crate::{
    constants::{SECONDS_PER_DAY, TREASURY_SEED, VAULT_SEED},
    error::VaultError,
    state::{Treasury, VaultConfig},
};

// Anchor checks account constraints field by field, in declaration order, and
// within one field it runs `has_one` before `constraint`. To keep the CLAUDE.md
// order (Paused before NotAgent) the pause check lives on `vault_config` and the
// agent check on the later `agent` field.
#[derive(Accounts)]
pub struct Pay<'info> {
    // (1) Paused
    #[account(
        mut,
        seeds = [VAULT_SEED, vault_config.owner.as_ref()],
        bump = vault_config.bump,
        constraint = !vault_config.paused @ VaultError::Paused
    )]
    pub vault_config: Account<'info, VaultConfig>,

    #[account(
        mut,
        seeds = [TREASURY_SEED, vault_config.key().as_ref()],
        bump = treasury.bump
    )]
    pub treasury: Account<'info, Treasury>,

    // (2) NotAgent — equivalent to `has_one = agent` on vault_config.
    #[account(constraint = agent.key() == vault_config.agent @ VaultError::NotAgent)]
    pub agent: Signer<'info>,

    /// CHECK: Any wallet may receive SOL. Whether a co-signature is required
    /// for this recipient is decided in the handler from the allowlist.
    /// The treasury cannot pay itself (that would only burn the daily budget).
    #[account(mut, constraint = recipient.key() != treasury.key() @ VaultError::InvalidRecipient)]
    pub recipient: UncheckedAccount<'info>,

    /// Optional extra signer: must be the firewall signer or the owner when the
    /// recipient is not allowlisted.
    pub cosigner: Option<Signer<'info>>,

    pub system_program: Program<'info, System>,
}

pub fn handle_pay(ctx: Context<Pay>, amount: u64) -> Result<()> {
    require!(amount > 0, VaultError::InvalidAmount);

    let config = &mut ctx.accounts.vault_config;

    // (3) Per-transaction limit.
    require!(amount <= config.per_tx_limit, VaultError::OverTxLimit);

    // (4) Reset the daily counter when the 24h window has passed.
    let now = Clock::get()?.unix_timestamp;
    let elapsed = now
        .checked_sub(config.day_start)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    if elapsed >= SECONDS_PER_DAY {
        config.spent_today = 0;
        config.day_start = now;
    }

    // (5) Daily limit.
    let new_spent = config
        .spent_today
        .checked_add(amount)
        .ok_or(VaultError::OverDailyLimit)?;
    require!(new_spent <= config.daily_limit, VaultError::OverDailyLimit);

    // (6) Recipients outside the allowlist need a co-signature from the
    // firewall signer or the owner.
    let recipient_key = ctx.accounts.recipient.key();
    if !config.allowlist.contains(&recipient_key) {
        let cosigned = ctx.accounts.cosigner.as_ref().is_some_and(|c| {
            c.key() == config.firewall_signer || c.key() == config.owner
        });
        require!(cosigned, VaultError::CosignRequired);
    }

    // Keep the treasury rent-exempt.
    let treasury_info = ctx.accounts.treasury.to_account_info();
    let rent_floor = Rent::get()?.minimum_balance(treasury_info.data_len());
    let remaining = treasury_info
        .lamports()
        .checked_sub(amount)
        .ok_or(VaultError::InsufficientFunds)?;
    require!(remaining >= rent_floor, VaultError::InsufficientFunds);

    // (7) Move lamports directly: the treasury is owned by this program.
    treasury_info.sub_lamports(amount)?;
    ctx.accounts.recipient.add_lamports(amount)?;
    config.spent_today = new_spent;
    Ok(())
}
