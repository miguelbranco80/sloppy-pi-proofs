# When can a caller act on a parent task’s result?

**Intent draft for Miguel · 8 December 2026.** Prepared parent-completion alternative for Pi Durable at `64dec65b9`. This is a proposed reading of the public contract. For a review from first principles, open the [paired examples](parent-child-review.md) before reading the worked case.

A parent has written “ready.” May the caller start the next piece of work on the understanding that the parent's ordinary children have finished? Pi exposes two useful operations. `getTask` lets a progress display read the latest committed record. `waitForTask` gives a caller the terminal receipt. The distinction matters when the record already contains the exact result the caller is waiting for. [Task API][api]

## One history, seen by three readers

Suppose parent P owns child C. P has a task-scoped document with value `draft`. A caller is already waiting for P, and a host observer is attached to stored commits. P and C are scripted tasks. Storage accepts each write, the session stays open, the caller stays attached and its wait is never cancelled. Take each observation after the indicated commit is published, before allowing the next scripted action.

| Moment | What a reader should be able to observe |
| --- | --- |
| C is still live. P requests successful completion with result `ready` and writes a summary entry in that transaction. | The summary is readable. P's record says `completing` and contains `ready`. Its document still exists. The caller waiting for P has no terminal receipt. |
| C finishes. | A caller may observe C's terminal record. That observation alone gives no receipt for P. Another ordinary descendant, if present, can still hold P. |
| All of P's ordinary work has drained. The scheduler publishes P's final commit. | P is terminal with its original `ready`. Its task-scoped document is retired. The continuously attached host commit observer sees this commit before the waiting caller's continuation runs. |

Holding preserves the parent's choice. If an abort is requested while P is already holding `ready`, the mark can cancel work below P. The eventual parent receipt still carries `ready`. The specification distinguishes the writes made by a task in its own transaction from cleanup the scheduler performs for an outcome it supplies itself. [Ownership and completion][finish] · [Abort of a completing task][abort] · [Publication order][publish]

## Where a stronger promise would change the answer

- **Which work counts?** Inspect the candidate state the finishing commit would create. An ordinary task created in that commit in a conversation P owns can hold P. A background task in that same conversation and its subtree are excluded. A conversation can accept new work after P finishes. P's earlier receipt still stands. [Ownership and completion][finish] · [Later conversation work][later]
- **What did the parent actually wait for?** In a join, the parent names tasks. Some policies let it name work it does not own. With `any`, its resumed phase learns which named tasks were terminal when the scheduler reserved it to run. Several may qualify. With `failFast`, a child's unsuccessful outcome can trigger cancellation of remaining siblings before the parent may resume. The parent chooses its own outcome. [Join rules][join] · [Reservation and wake][wake]
- **What survives a process stop?** Suppose P's final transaction reached storage and the process disappeared before telling its caller. A fresh wait by task ID must return the original `ready`, and P's task document must already be retired. If storage contained only the earlier held outcome and C is still parked, the result is recorded but the document is still present and a fresh wait stays pending. The former waiter's callback belongs to the old process. Which state survived can matter even when the old caller saw silence in both histories. [Reconciliation at open][finish] · [Atomic storage and publication][atomic] · [Handle lifetime][handles] · [Four interruption points](parent-child-study.md#what-survives-a-process-stop)
- **What makes progress possible?** An early receipt would be wrong even if the system later caught up. Eventual receipt additionally needs ordinary descendants to drain, eligible reconciliation to run, storage to finish its calls, and the session to keep serving the attached waiter. Under those assumptions the draft promises eventual delivery. It gives no elapsed-time deadline. These are premises for Miguel to review. [Finish rules][finish] · [Publication order][publish]

## What would persuade us

First ask someone to select an API for a progress display and then for a caller that must act only after completion. Ask them to predict unfamiliar histories. Record separately what they expect Pi to promise and what wording led them there. Then check the model and actual Pi against those decisions. As a control, take a history ending with the right records and move the parent receipt ahead of the child's completion. A checker for this contract must reject the altered history even though the final data agrees.

The examples derive from the pinned specification and prior source inspection. Human review, fresh withheld examples, an executable model, implementation comparisons, and proofs are pending. [Paired review examples](parent-child-review.md) · [Experiment design and default tools](parent-child-study.md#2-establish-the-model-and-its-connection-to-actual-pi)

[api]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L2362
[atomic]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L61
[finish]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L2759
[abort]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L1123
[publish]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L1916
[later]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L2786
[join]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L2794
[wake]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L2888
[handles]: https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L1174
