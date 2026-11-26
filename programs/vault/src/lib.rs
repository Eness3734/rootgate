pub mod constants;
pub mod error;
pub mod instructions;
pub mod state;

use anchor_lang::prelude::*;

pub use constants::*;
pub use instructions::*;
pub use state::*;

declare_id!("41r52GdeAJzUwEDCLuFxhpNAQ4vxEeg8tpMDdZvbzfjZ");

#[program]
pub mod vault {
    use super::*;

    pub fn initialize(
        ctx: Context<Initialize>,
        agent: Pubkey,
        firewall_signer: Pubkey,
        per_tx_limit: u64,
        daily_limit: u64,
    ) -> Result<()> {
        crate::instructions::initialize::handle_initialize(
            ctx,
            agent,
            firewall_signer,
            per_tx_limit,
            daily_limit,
        )
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        crate::instructions::deposit::handle_deposit(ctx, amount)
    }

    pub fn add_allowed(ctx: Context<OwnerOnly>, address: Pubkey) -> Result<()> {
        crate::instructions::admin::handle_add_allowed(ctx, address)
    }

    pub fn remove_allowed(ctx: Context<OwnerOnly>, address: Pubkey) -> Result<()> {
        crate::instructions::admin::handle_remove_allowed(ctx, address)
    }

    pub fn set_paused(ctx: Context<OwnerOnly>, paused: bool) -> Result<()> {
        crate::instructions::admin::handle_set_paused(ctx, paused)
    }

    pub fn pay(ctx: Context<Pay>, amount: u64) -> Result<()> {
        crate::instructions::pay::handle_pay(ctx, amount)
    }

    pub fn withdraw(ctx: Context<Withdraw>, amount: u64) -> Result<()> {
        crate::instructions::withdraw::handle_withdraw(ctx, amount)
    }

    pub fn update_config(
        ctx: Context<OwnerOnly>,
        agent: Option<Pubkey>,
        firewall_signer: Option<Pubkey>,
        per_tx_limit: Option<u64>,
        daily_limit: Option<u64>,
    ) -> Result<()> {
        crate::instructions::admin::handle_update_config(
            ctx,
            agent,
            firewall_signer,
            per_tx_limit,
            daily_limit,
        )
    }
}
