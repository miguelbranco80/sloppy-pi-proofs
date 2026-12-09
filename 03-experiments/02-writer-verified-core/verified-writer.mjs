// Stage 3A · Thin async WriterHost shell around the Dafny-verified WriterCore state machine.
// Zero failure-classification or ordering logic lives in JS: every decision is made by the
// machine-checked Dafny core compiled in gen/WriterCore.js.
import path from "node:path";
import { withoutAbortSignal } from "@earendil-works/chord/context";
import { PI_ROOT } from "../01-writer-group-commit/pi-loader.mjs";
import { _dafny, BigNumber, WriterCore } from "./load-core.mjs";

const { SessionFailed } = await import(path.join(PI_ROOT, "packages/durable/src/errors.ts"));

const Core = WriterCore.__default;

export class VerifiedWriter {
	#host;
	#queue = [];
	#flight = false;
	#unpublished = new Map();
	#newest = undefined;

	constructor(host) {
		this.#host = host;
	}

	admit(spec) {
		const outcome = Promise.withResolvers();
		outcome.promise.catch(() => {});
		const part = {
			...spec,
			outcome: outcome.promise,
			settle: {
				resolve: () => {
					part.done = true;
					outcome.resolve();
				},
				reject: (error) => {
					part.done = true;
					outcome.reject(error);
				},
			},
			done: false,
			gate: Promise.withResolvers(),
		};
		for (const key of spec.keys) this.#unpublished.set(key, part);
		this.#newest = part;
		this.#queue.push(part);
		this.#pump();
		return part;
	}

	gate(key) {
		return this.#unpublished.get(key)?.gate.promise;
	}

	drained() {
		return this.#newest?.gate.promise;
	}

	get unpublished() {
		return this.#unpublished.size;
	}

	#pump() {
		if (this.#flight || this.#queue.length === 0) return;
		this.#flight = true;
		const parts = this.#queue;
		this.#queue = [];
		void this.#flush(parts);
	}

	async #flush(parts) {
		const stored = parts.filter((p) => p.writes !== undefined);
		const seqs = [];
		let rejectedError;
		let refusedError;
		let unexpectedError;
		const adoptErrors = new Map();
		const listenerErrors = new Map();

		const resolveErr = (errRef) => {
			if (errRef.is_ExternalErr) return this.#host.failure()?.error;
			if (errRef.is_StorageRejectErr) return rejectedError;
			if (errRef.is_RefusalErr) return refusedError;
			if (errRef.is_MissingReceiptErr) return new Error("Storage committed without adopting the batch");
			if (errRef.is_AdoptErr) return adoptErrors.get(errRef.dtor_pos.toNumber());
			if (errRef.is_ListenerErr) return listenerErrors.get(errRef.dtor_pos.toNumber());
			if (errRef.is_UnexpectedErr) return unexpectedError;
			return undefined;
		};

		const descs = _dafny.Seq.of(
			...parts.map((p) =>
				WriterCore.PartDesc.create_PartDesc(
					p.writes === undefined ? WriterCore.PartKind.create_Held() : WriterCore.PartKind.create_Stored(),
					BigNumber(p.index),
				),
			),
		);
		let state = Core.Init(descs);

		const runSyncCmd = (cmd) => {
			if (cmd.is_ResolvePart) {
				const part = parts[cmd.dtor_pos.toNumber()];
				part.settle.resolve();
				this.#open(part);
			} else if (cmd.is_RejectPublishedPart) {
				const part = parts[cmd.dtor_pos.toNumber()];
				const err = cmd.dtor_isSessionFailed ? this.#failed(resolveErr(cmd.dtor_err)) : resolveErr(cmd.dtor_err);
				part.settle.reject(err);
				this.#open(part);
			} else if (cmd.is_UnpublishPart) {
				const part = parts[cmd.dtor_pos.toNumber()];
				const err = cmd.dtor_isSessionFailed ? this.#failed(resolveErr(cmd.dtor_err)) : resolveErr(cmd.dtor_err);
				this.#unpublish(part, err);
			} else if (cmd.is_ReportListenerErr) {
				const pos = cmd.dtor_pos.toNumber();
				this.#host.report(listenerErrors.get(pos), parts[pos].context);
			} else if (cmd.is_CallHostFail) {
				const own = [];
				const ownSeq = cmd.dtor_ownLineIndices;
				for (let k = 0; k < ownSeq.length; k++) own.push(ownSeq[k].toNumber());
				this.#host.fail(resolveErr(cmd.dtor_err), cmd.dtor_atLineIndex.toNumber(), own);
			} else if (cmd.is_ClearUnpublishedAndOpen) {
				const part = parts[cmd.dtor_pos.toNumber()];
				this.#unregister(part);
				this.#open(part);
			} else {
				throw new Error(`Unexpected async command in sync executor: ${cmd.toString()}`);
			}
		};

		const drive = async (cmds) => {
			for (let k = 0; k < cmds.length; k++) {
				const cmd = cmds[k];
				if (cmd.is_RunStorageCommit) {
					let settlement;
					try {
						const result = await this.#host.commit(
							stored.map((p) => p.writes),
							(index, seq) => {
								seqs[index] = seq;
							},
							withoutAbortSignal(stored[0].context),
						);
						const mask = _dafny.Seq.of(...Array.from({ length: stored.length }, (_, i) => seqs[i] !== undefined));
						if (result.kind === "refused") {
							refusedError = result.refused;
							settlement = WriterCore.CommitSettlement.create_CommitRefused(mask, BigNumber(result.stored));
						} else {
							settlement = WriterCore.CommitSettlement.create_CommitStored(mask, BigNumber(result.stored));
						}
					} catch (error) {
						rejectedError = error;
						const mask = _dafny.Seq.of(...Array.from({ length: stored.length }, (_, i) => seqs[i] !== undefined));
						settlement = WriterCore.CommitSettlement.create_CommitRejected(mask);
					}
					const next = Core.StepCommitDone(state, settlement, this.#host.failure() !== undefined);
					state = next[0];
					await drive(next[1]);
				} else if (cmd.is_Hop) {
					await hop();
				} else if (cmd.is_ExecPublish) {
					const pos = cmd.dtor_pos.toNumber();
					const part = parts[pos];
					const seq = cmd.dtor_hasSeq ? seqs[cmd.dtor_seqIdx.toNumber()] : undefined;
					let failure;
					let external;
					const publication = this.#host.publishing(() => {
						external = this.#host.failure();
						if (external !== undefined) return;
						this.#unregister(part);
						try {
							if (part.writes !== undefined) this.#host.stored(part.writes);
							failure = part.publish(seq);
						} catch (error) {
							failure = { kind: "adoption", error };
						}
					}, part.context);
					if (publication !== undefined) await publication;
					let pubOutcome;
					if (external !== undefined) {
						pubOutcome = WriterCore.PublishOutcome.create_PubExternalFailed();
					} else if (failure?.kind === "adoption") {
						adoptErrors.set(pos, failure.error);
						pubOutcome = WriterCore.PublishOutcome.create_PubAdoptionThrow();
					} else if (failure?.kind === "listener") {
						listenerErrors.set(pos, failure.error);
						pubOutcome = WriterCore.PublishOutcome.create_PubListenerThrow();
					} else {
						pubOutcome = WriterCore.PublishOutcome.create_PubOk();
					}
					const next = Core.StepPublishCompleted(state, pubOutcome, this.#host.failure() !== undefined);
					state = next[0];
					await drive(next[1]);
				} else if (cmd.is_YieldMicrotask) {
					await Promise.resolve();
					const next = Core.StepFinalizeFailure(state);
					state = next[0];
					await drive(next[1]);
				} else {
					runSyncCmd(cmd);
				}
			}
		};

		try {
			const start = Core.StepStartFlush(state, this.#host.failure() !== undefined);
			state = start[0];
			await drive(start[1]);
			while (state.dtor_phase.is_Publishing) {
				const step = Core.StepNextPart(state);
				state = step[0];
				await drive(step[1]);
			}
		} catch (error) {
			unexpectedError = error;
			if (!state.dtor_phase.is_Done) {
				const abandoned = Core.StepAbandon(state);
				state = abandoned[0];
				for (let k = 0; k < abandoned[1].length; k++) runSyncCmd(abandoned[1][k]);
			}
		}

		// Drain any parts queued while this flush ran if the Session failed.
		const failure = this.#host.failure();
		if (failure !== undefined) {
			const queued = this.#queue;
			this.#queue = [];
			for (const part of queued) this.#unpublish(part, new SessionFailed(failure.error));
		}

		this.#flight = false;
		this.#pump();
	}

	#failed(error) {
		const failure = this.#host.failure();
		return new SessionFailed(failure !== undefined ? failure.error : error);
	}

	#unpublish(part, error) {
		part.discard();
		part.settle.reject(error);
		this.#unregister(part);
		this.#open(part);
	}

	#unregister(part) {
		for (const key of part.keys) if (this.#unpublished.get(key) === part) this.#unpublished.delete(key);
	}

	#open(part) {
		part.gate.resolve();
		if (this.#newest === part) this.#newest = undefined;
	}
}

function hop() {
	if (typeof setImmediate === "function") return new Promise((resolve) => setImmediate(resolve));
	const channel = new MessageChannel();
	return new Promise((resolve) => {
		channel.port1.onmessage = () => {
			channel.port1.close();
			resolve();
		};
		channel.port2.postMessage(undefined);
	});
}

// Named export matching Pi Durable's src/session/writer.ts for drop-in testing.
export { VerifiedWriter as Writer };
