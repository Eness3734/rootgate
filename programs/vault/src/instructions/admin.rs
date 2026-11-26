use anchor_lang::prelude::*;

use crate::{
    constants::{MAX_ALLOWLIST, VAULT_SEED},
    error::VaultError,
    state::VaultConfig,
};

/// Accounts shared by owner-only settings instructions.
#[derive(Accounts)]
pub struct OwnerOnly<'info> {
    pub owner: Signer<'info>,

    #[account(
        mut,
        seeds = [VAULT_SEED, owner.key().as_ref()],
        bump = vault_config.bump,
        has_one = owner
    )]
    pub vault_config: Account<'info, VaultConfig>,
}

/// Adds `address` to the allowlist. Adding an existing address is a no-op.
pub fn handle_add_allowed(ctx: Context<OwnerOnly>, address: Pubkey) -> Result<()> {
    let allowlist = &mut ctx.accounts.vault_config.allowlist;
    if allowlist.contains(&address) {
        return Ok(());
    }
    require!(allowlist.len() < MAX_ALLOWLIST, VaultError::AllowlistFull);
    allowlist.push(address);
    Ok(())
}

/// Removes `address` from the allowlist. Removing a missing address is a no-op.
pub fn handle_remove_allowed(ctx: Context<OwnerOnly>, address: Pubkey) -> Result<()> {
    ctx.accounts
        .vault_config
        .allowlist
        .retain(|allowed| allowed != &address);
    Ok(())
}

pub fn handle_set_paused(ctx: Context<OwnerOnly>, paused: bool) -> Result<()> {
    ctx.accounts.vault_config.paused = paused;
    Ok(())
}

/// Changes the agent, the firewall signer and/or the limits. `None` keeps the current
/// value. The resulting limits must pass the same check as `initialize`.
pub fn handle_update_config(
    ctx: Context<OwnerOnly>,
    agent: Option<Pubkey>,
    firewall_signer: Option<Pubkey>,
    per_tx_limit: Option<u64>,
    daily_limit: Option<u64>,
) -> Result<()> {
    let config = &mut ctx.accounts.vault_config;
    let per_tx = per_tx_limit.unwrap_or(config.per_tx_limit);
    let daily = daily_limit.unwrap_or(config.daily_limit);
    VaultConfig::validate_limits(per_tx, daily)?;
    if let Some(agent) = agent {
        config.agent = agent;
    }
    if let Some(firewall_signer) = firewall_signer {
        config.firewall_signer = firewall_signer;
    }
    config.per_tx_limit = per_tx;
    config.daily_limit = daily;
    Ok(())
}
