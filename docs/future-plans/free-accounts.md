# Free accounts by operator grant

**Moved 2026-11-29.** This plan now lives in the hosted service's repository, `metalist-hosted`, at `docs/plans/free-accounts.md`, which holds the only copy kept up to date (taken from this repository's commit `8ed272d2`). Free accounts are granted by the operator in the control plane; none of it is built in MetaList.

**What stays here:** MetaList reads only the account's plan and its state. A revoked or ended grant enters the unpaid state exactly as a lapsed subscription does, and that state's behaviour in the app (read-only, then retention, export always working) is in [hosted-account-states.md](hosted-account-states.md), part of the interface between the two repositories.
