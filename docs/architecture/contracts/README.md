# Contracts between modules

APIs and types at module boundaries. A contract change needs an ADR and updates in every affected module.
A module whose counterpart is not ready yet works against a mock of the contract (the `fixtures` exports, `FakeFnn`).

- [protocol.md](protocol.md): `@framemesh/protocol`: wire types, crypto, frame verification, Replay format.
- [fnn-rpc.md](fnn-rpc.md): the `fnn` v0.10.1 JSON-RPC surface used by `@framemesh/fnn`.
