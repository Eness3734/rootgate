use anchor_lang::prelude::*;

use crate::{
    constants::{TREASURY_SEED, VAULT_SEED},
    error::VaultError,
    state::{Treasury, VaultConfig},
};

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,

    #[account(
        init,
        payer = owner,
        space = 8 + VaultConfig::INIT_SPACE,
        seeds = [VAULT_SEED, owner.key().as_ref()],
        bump
    )]
    pub vault_config: Account<'info, VaultConfig>,

    #[account(
        init,
        payer = owner,
        space = 8 + Treasury::INIT_SPACE,
        seeds = [TREASURY_SEED, vault_config.key().as_ref()],
        bump
    )]
    pub treasury: Account<'info, Treasury>,

    pub system_program: Program<'info, System>,
}

pub fn handle_initialize(
    ctx: Context<Initialize>,
    agent: Pubkey,
    firewall_signer: Pubkey,
    per_tx_limit: u64,
    daily_limit: u64,
) -> Result<()> {
    require!(
        per_tx_limit > 0 && daily_limit > 0 && per_tx_limit <= daily_limit,
        VaultError::InvalidLimits
    );

    let config = &mut ctx.accounts.vault_config;
    config.owner = ctx.accounts.owner.key();
    config.agent = agent;
    config.firewall_signer = firewall_signer;
    config.per_tx_limit = per_tx_limit;
    config.daily_limit = daily_limit;
    config.spent_today = 0;
    config.day_start = Clock::get()?.unix_timestamp;
    config.paused = false;
    config.allowlist = Vec::new();
    config.bump = ctx.bumps.vault_config;

    ctx.accounts.treasury.bump = ctx.bumps.treasury;
    Ok(())
}
