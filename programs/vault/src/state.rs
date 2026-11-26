use anchor_lang::prelude::*;

use crate::{constants::MAX_ALLOWLIST, error::VaultError};

/// Per-owner vault settings. PDA seeds: ["vault", owner].
#[account]
#[derive(InitSpace)]
pub struct VaultConfig {
    pub owner: Pubkey,
    /// Key allowed to call `pay`.
    pub agent: Pubkey,
    /// Extra signer required for payments to non-allowlisted recipients.
    pub firewall_signer: Pubkey,
    pub per_tx_limit: u64,
    pub daily_limit: u64,
    pub spent_today: u64,
    /// Unix timestamp (seconds) when the current 24h window started.
    pub day_start: i64,
    pub paused: bool,
    #[max_len(MAX_ALLOWLIST)]
    pub allowlist: Vec<Pubkey>,
    pub bump: u8,
}

/// Program-owned account that holds the vault's SOL.
/// PDA seeds: ["treasury", vault_config].
#[account]
#[derive(InitSpace)]
pub struct Treasury {
    pub bump: u8,
}

impl VaultConfig {
    /// Limits must be non-zero and the per-transaction limit cannot exceed the daily one.
    pub fn validate_limits(per_tx_limit: u64, daily_limit: u64) -> Result<()> {
        require!(
            per_tx_limit > 0 && daily_limit > 0 && per_tx_limit <= daily_limit,
            VaultError::InvalidLimits
        );
        Ok(())
    }
}
