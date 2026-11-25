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
