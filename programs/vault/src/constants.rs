use anchor_lang::prelude::*;

/// Seed prefix for the VaultConfig PDA: ["vault", owner].
#[constant]
pub const VAULT_SEED: &[u8] = b"vault";

/// Seed prefix for the Treasury PDA: ["treasury", vault_config].
#[constant]
pub const TREASURY_SEED: &[u8] = b"treasury";

/// Maximum number of recipients in the allowlist.
/// (No #[constant]: the IDL does not support `usize`.)
pub const MAX_ALLOWLIST: usize = 10;

/// Length of the daily spending window in seconds (24 hours).
#[constant]
pub const SECONDS_PER_DAY: i64 = 86_400;
