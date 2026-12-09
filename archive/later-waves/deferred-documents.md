# One transaction, several observations

**Document case for comparison (parked for a later wave).** This source map and its eight candidate claim families belong to the document/observation wave. The [Pi Durable target ranking](../../02-approach/pi-durable-targets.md) places `Writer` and `JsonlStorage` ahead of it.

When does a document edit “count”? A caller may be asking whether the next Session read sees it, whether an observer has received it, or whether a fresh Session can recover it. Pi specifies all three. An experiment that compares only the final JSON could pass with the wrong answer to two of those questions.

## An edit that two readers see at different times

Suppose a synthetic conversation already has a document `Caption` containing `{text: ""}` at stored sequence `s`. Its history is `latest`, its fork policy is `initial`, and its definition version matches storage. An `observeDoc` observer, a watch, and an `observeCommits` observer are attached at this baseline. Give the two deferred commits an infinite window so the example controls the flush. The table gives **predicted observations from the contract** at settled boundaries. It is a worked example for review. [Deferred commit rules][defer] · [Observer and watch contracts][observe]

| Action | Session snapshot and synchronous document observer | Watch with delivery paused before start | Storage and stored-commit observer |
| --- | --- | --- | --- |
| Append `a` in an eligible deferred commit, then await it. | Snapshot reads `a`. The document observer advances to `a`. | Its acquisition value is still the empty string. | Stored text is empty. No publication for this edit. |
| Append `b` the same way. | Snapshot reads `ab`. The document observer has advanced twice. | Both changes can be waiting in one frame. | Stored text is still empty. |
| Start the watch and let its callback finish. | The document observer has nothing new to receive. | One callback can carry `ab` with operations that take the acquisition value to `ab`. | No write. |
| In an immediate commit, acquire `Caption` without editing it and append an ordinary entry to the conversation. Await success. | Snapshot still reads `ab`. The flush alone produces no further `Caption` advance. | It keeps `ab`. | One stored batch includes the entry and the held content. Its publication carries both, at a sequence greater than `s`. Applying the document operations to the empty baseline gives `ab`. |

Now branch after the second append. If the Session is lost before any flush, a fresh Session built over the last durable image reads the empty text. If it is lost after the successful immediate commit, it reads `ab` and finds the entry. An orderly close also attempts to flush held changes, so it would answer a different question from losing volatile state. Existing tests cover both the publication distinction and simulated reopen. [Publication examples][deftest] · [Recovery example][reopentest]

There is a second distinction even for immediate writes. If storage issues a receipt and the call subsequently rejects, a healthy Session that can adopt that batch publishes it. The caller still receives the storage error and the Session fails. A caller's rejected promise alone cannot tell us the stored value. If adoption itself fails, storage can be ahead of publication until reopen. Record the receipt, caller outcome, publication, and reopened read as separate observations. [Failure contract][failure] · [Writer][writer]

## Follow the source at the pinned revision

| Boundary | Where to read and what to look for |
| --- | --- |
| **Caller → transaction** | `Session.commit` queues a job. `#runCommit` runs the callback and settles it, discards an empty write set, and chooses a held or stored admission. Table reads follow a read-before-table-write rule. Document drafts support read-your-writes. [Session entry][session] · [Admission][admission] · [Transaction rules][txspec] |
| **Draft → storage plan** | `settleSuccess` prepares drafts. `planDocument` selects a creation base, copy descriptor, retirement-only plan, version base, candidate delta, or empty result. Later assembly calls the checkpoint policy for an ordinary candidate delta and can replace it with a base. The early branch alone cannot establish what is written. [Settlement][settle] · [Document decision][plan] · [Final assembly][assemble] |
| **Plan → receipt** | The writer groups stored jobs while preserving logical batch boundaries. The storage interface describes ordered receipts, a refused suffix, and an unknown outcome on rejection. The in-memory adapter and the reusable storage cases provide distinct things to inspect. [Writer][writer] · [Storage interface][storage] · [Memory commit][memory] · [Conformance cases][suite] |
| **Receipt → publication** | The writer publishes in admission order. `Transaction.adopt` builds descriptions for document observers and for stored-commit observers. They can differ when earlier edits were held. A deadline-only flush takes a separate path. [Adoption][adopt] · [Held-only flush][flush] · [Session publication][publish] |
| **Publication → read or delivery** | `snapshotAsOf` resolves a visible entry and its owning conversation before looking up the incarnation alive at that commit. A watch acquires a baseline and can fold later updates. Retirement followed by recreation can reach a synchronous observer as two calls and a watch as one folded delivery. [Historical lookup][asof] · [Fork rules][fork] · [Watch semantics][observe] · [Watch examples][watchtest] |

## Candidate claim register

These are proposed commitments for the ordinary transaction/document/storage study. Each row is grounded in the pinned contract or source. Each currently awaits intent review and new verification. The historical pilots in the [decision record](../context-and-decisions.md) have their own scope.

| ID | Promise to adjudicate | A case that distinguishes plausible readings |
| --- | --- | --- |
| C1 | Settlement seals drafts. A failing callback or checkpoint contributes no document or table write. A stored logical batch is atomic. | Change two documents and stage an entry, then have the checkpoint fail. Prior snapshots and stored entries must agree about the outcome. [Settlement][settle] · [Document cases][doctest] |
| C2 | An address can have successive incarnations. A rewindable historical read selects the one alive at the entry's commit, in its owning ancestor. | Retire and recreate at one sequence. Read on either side. Fork at the first of two entries in one commit. The entry cutoff and the document cutoff differ. [Lifetime rules][lifetime] · [Fork cases][forktest] |
| C3 | Creation and version changes require a base. An ordinary change uses the checkpoint decision. Replaying a base and its subsequent deltas reconstructs the stored value. | A migration reached only through a snapshot leaves storage alone. A later transaction may need a version base even with equal JSON. A nonempty structural edit can also end at equal JSON. [Checkpoint and version rules][checkpoint] · [Migration cases][migrationtest] |
| C4 | Batching preserves each stored commit's sequence and all-or-none writes. A known refusal preserves a prefix. Earlier receipts still matter if a storage call rejects. | Group two batches. Separately model a refusal of the second and rejection after the first receipt. Inspect both promises, the stream, and reopened contents. [Storage interface][storage] · [Group-commit tests][grouptest] |
| C5 | A deferred request is held only for eligible writes. The live and stored values can diverge until a qualifying store. | Compare the opening trace with one that also creates a document, or with a normal commit that reads the held document and writes nothing. These changes affect when the hold is stored. [Deferred rules][defer] · [Eligibility][hold] |
| C6 | Acquisition pairs a baseline with a subscription. Delivered watch operations replay from the last delivered value. Retirement and recreation have address-level meaning. | Stop delivery between two changes, then retire and recreate at the same address. Check last value, replacement, retirement flag, identity of the incarnation, and later end behavior. [Watch contract][observe] · [Watch cases][watchtest] |
| C7 | From an agreed baseline, replaying a healthy Session's stored publications reconstructs live document membership and values **at the corresponding published sequence**. | Check after each published batch, even when storage already has another. Project a retirement as absence. A definition-free copy requires resolving the declared stored source. Record any failure that creates a gap needing reinitialization. [Publication contract][defer] · [Copy rules][fork] · [Publication tests][deftest] |
| C8 | A pending conflicting job can advance when the prior publication gate opens. An eligible held value can reach storage when an applicable flush trigger runs successfully. | Compare a finite deadline on a serviced timer with an infinite window and no other trigger. State the fairness and successful-settlement assumptions needed for any eventual-delivery claim. [Writer gates][writer] · [Flush triggers][defer] |

Compare values structurally unless the API promises identity. Where it does, the trace needs an explicit “same reference as the previous result” observation. Conversely, comparing the order of unrelated changes in a `CommitPublication` would invent a promise. Preserve the order of published commits, the required ordering at a single address, and the distinction between internal receipts and visible callbacks. [Publication type][pubtype] · [Transcript reference promise][refpromise]

One wording choice already deserves a reader's attention. Section 3.3 describes a watch in terms of the incarnation it acquires. Sections 9.1 and 9.2 describe following the address across a later recreation, and a Session test expects that delivery. C6 therefore treats one incarnation as the initial baseline and the address as the continuing subscription. A compact contract that kept only the first phrase would predict a different result. [Acquisition summary][acquirewatch] · [Detailed contract][observe] · [Retire/recreate example][watchtest]

[Home](../../README.md) · [Active plan](../../02-approach/plan.md)

[defer]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L2014
[observe]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L6175
[deftest]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/test/session-deferred-commits.test.ts#L520
[reopentest]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/test/session-deferred-commits.test.ts#L637
[failure]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L6932
[writer]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/writer.ts#L72
[session]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/session.ts#L437
[admission]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/session.ts#L1079
[txspec]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L1853
[settle]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/transaction.ts#L813
[plan]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/transaction.ts#L1258
[assemble]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/transaction.ts#L1099
[storage]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/types.ts#L1379
[memory]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/storage/memory.ts#L270
[suite]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/testing/storage-conformance.ts#L129
[adopt]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/transaction.ts#L949
[flush]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/session.ts#L1257
[publish]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/session.ts#L1330
[asof]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/session.ts#L745
[fork]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L1803
[watchtest]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/test/session-watches.test.ts#L390
[doctest]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/test/session-documents.test.ts#L187
[lifetime]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L1378
[forktest]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/test/session-forks.test.ts#L156
[checkpoint]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L1713
[migrationtest]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/test/session-checkpoints-migrations.test.ts#L808
[grouptest]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/test/session-group-commit.test.ts#L169
[hold]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/transaction.ts#L845
[pubtype]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L1403
[refpromise]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L6524
[acquirewatch]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L1568
