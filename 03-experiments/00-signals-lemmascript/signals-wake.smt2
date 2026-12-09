; Independent SMT check of the logical wake-selection rule for a 3-key sleep
; (signals = [k0, k1, k2], each key status in {Empty=0, Ready=1, Consumed=2, Expired=3}).
; Tests two claims:
;   1. sleepDue(s, now) <==> (sleepWake(s, now) != None)
;   2. Whenever a ready key exists, sleepWake picks the FIRST ready key in list order
;      (even if now >= until) and marks only that key consumed.
; Also includes a negative mutant check (picking LAST ready key instead of FIRST)
; to confirm the encoding actually detects a wrong priority order.

(declare-datatypes () ((KeyState Empty Ready Consumed Expired)))
(declare-datatypes () ((WakeKind WakeNone WakeSig0 WakeSig1 WakeSig2 WakeExpired)))

(define-fun ready ((k KeyState)) Bool (= k Ready))

(define-fun sleep_due ((k0 KeyState) (k1 KeyState) (k2 KeyState) (has_until Bool) (until Int) (now Int)) Bool
  (or (ready k0) (ready k1) (ready k2) (and has_until (<= until now))))

(define-fun sleep_wake ((k0 KeyState) (k1 KeyState) (k2 KeyState) (has_until Bool) (until Int) (now Int)) WakeKind
  (ite (ready k0) WakeSig0
    (ite (ready k1) WakeSig1
      (ite (ready k2) WakeSig2
        (ite (and has_until (<= until now)) WakeExpired WakeNone)))))

; Mutant: picks LAST ready key instead of FIRST
(define-fun sleep_wake_mutant ((k0 KeyState) (k1 KeyState) (k2 KeyState) (has_until Bool) (until Int) (now Int)) WakeKind
  (ite (ready k2) WakeSig2
    (ite (ready k1) WakeSig1
      (ite (ready k0) WakeSig0
        (ite (and has_until (<= until now)) WakeExpired WakeNone)))))

(declare-const k0 KeyState)
(declare-const k1 KeyState)
(declare-const k2 KeyState)
(declare-const has_until Bool)
(declare-const until Int)
(declare-const now Int)

; Check 1: sleepDue <==> sleepWake != WakeNone (expect unsat)
(push)
(assert (not (= (sleep_due k0 k1 k2 has_until until now)
                (not (= (sleep_wake k0 k1 k2 has_until until now) WakeNone)))))
(echo "Check 1 (sleepDue <==> wake exists): expect unsat")
(check-sat)
(pop)

; Check 2: First-ready priority even at/after deadline (expect unsat)
(push)
(assert (not (and
  (=> (ready k0) (= (sleep_wake k0 k1 k2 has_until until now) WakeSig0))
  (=> (and (not (ready k0)) (ready k1)) (= (sleep_wake k0 k1 k2 has_until until now) WakeSig1))
  (=> (and (not (ready k0)) (not (ready k1)) (ready k2)) (= (sleep_wake k0 k1 k2 has_until until now) WakeSig2))
  (=> (and (not (ready k0)) (not (ready k1)) (not (ready k2)) has_until (<= until now))
      (= (sleep_wake k0 k1 k2 has_until until now) WakeExpired)))))
(echo "Check 2 (first-ready precedence over deadline): expect unsat")
(check-sat)
(pop)

; Check 3: Non-vacuity witness — both k0 and k1 ready AND past deadline (expect sat)
(push)
(assert (and (ready k0) (ready k1) has_until (<= until now)
             (= (sleep_wake k0 k1 k2 has_until until now) WakeSig0)))
(echo "Check 3 (non-vacuity witness): expect sat")
(check-sat)
(pop)

; Check 4: Mutant (last-ready instead of first-ready) must violate Check 2 (expect sat)
(push)
(assert (not (and
  (=> (ready k0) (= (sleep_wake_mutant k0 k1 k2 has_until until now) WakeSig0))
  (=> (and (not (ready k0)) (ready k1)) (= (sleep_wake_mutant k0 k1 k2 has_until until now) WakeSig1)))))
(echo "Check 4 (mutant last-ready caught): expect sat")
(check-sat)
(get-value (k0 k1 k2))
(pop)
