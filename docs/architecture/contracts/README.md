# Contracts between modules

APIs and types at module boundaries (OpenAPI, `.d.ts`, Rust traits). They are fixed in M0.
A contract change = an ADR + tasks for the owners of every affected module; both leads accept the ADR.
Until the other side's module is ready, we work against a mock of the contract.
