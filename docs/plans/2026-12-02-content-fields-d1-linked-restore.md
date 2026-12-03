# Native D1 linked revision restore plan

1. Add a content restore contribution through the canonical D1 command. Test revoked access, source drift, different source with identical values, replay, and the linked undo parent on Miniflare D1. Run the existing PostgreSQL lifecycle suite.
2. Add a fields restore contribution with the existing recursive node codec and credential-preserving rules. Verify the source revision, current optimistic version, and predicted replacement values and block document in the same batch. Test a previously absent block document, exact replay, and forced sibling rollback.
3. Integrate both with the PrimCMS editor and its host auth, linked undo and operation receipts. Qualify on both native runtimes and from the normal editor route.
4. Restore a minimal Blocks type on D1 and PostgreSQL. Verify that the canonical body and supported fields roll back, dormant columns preserve their current values, and the same source and expected version can replay.
