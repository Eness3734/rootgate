use anchor_lang::prelude::*;

#[error_code]
pub enum VaultError {
    #[msg("Vault is paused")]
    Paused,
    #[msg("Signer is not the registered agent")]
    NotAgent,
    #[msg("Amount exceeds the per-transaction limit")]
    OverTxLimit,
    #[msg("Amount exceeds the daily limit")]
    OverDailyLimit,
    #[msg("Recipient is not allowlisted; firewall or owner co-signature required")]
    CosignRequired,
    #[msg("Allowlist is full")]
    AllowlistFull,
    #[msg("Limits must be non-zero and per_tx_limit <= daily_limit")]
    InvalidLimits,
    #[msg("Amount must be greater than zero")]
    InvalidAmount,
    #[msg("Treasury would fall below its rent-exempt minimum")]
    InsufficientFunds,
    #[msg("The treasury cannot pay itself")]
    InvalidRecipient,
}
