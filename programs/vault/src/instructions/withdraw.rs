use anchor_lang::prelude::*;

use crate::{
    constants::{TREASURY_SEED, VAULT_SEED},
    error::VaultError,
    state::{Treasury, VaultConfig},
};

/// Owner takes SOL back from the treasury to their own wallet. Works while paused
/// (pausing stops the agent, not the owner) and never touches the agent's limits.
#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        seeds = [VAULT_SEED, owner.key().as_ref()],
        bump = vault_config.bump,
        has_one = owner
    )]
    pub vault_config: Account<'info, VaultConfig>,

    #[account(
        mut,
        seeds = [TREASURY_SEED, vault_config.key().as_ref()],
        bump = treasury.bump
    )]
    pub treasury: Account<'info, Treasury>,
}

pub fn handle_withdraw(ctx: Context<Withdraw>, amount: u64) -> Result<()> {
    require!(amount > 0, VaultError::InvalidAmount);

    // Keep the treasury rent-exempt.
    let treasury_info = ctx.accounts.treasury.to_account_info();
    let rent_floor = Rent::get()?.minimum_balance(treasury_info.data_len());
    let remaining = treasury_info
        .lamports()
        .checked_sub(amount)
        .ok_or(VaultError::InsufficientFunds)?;
    require!(remaining >= rent_floor, VaultError::InsufficientFunds);

    // The treasury is program-owned, so lamports move directly (no CPI).
    treasury_info.sub_lamports(amount)?;
    ctx.accounts.owner.add_lamports(amount)?;
    Ok(())
}
