import { createDetectionOrderTracker } from './detection-order.js';

const EVALUATED_REASONS = new Set(['defect_detected', 'no_defect_detected']);
const ERROR_REASONS = Object.freeze({
  model_timeout: 'AI did not finish before the deadline',
  model_busy: 'AI is processing another request',
  model_unreachable: 'AI service could not be reached',
  model_unavailable: 'AI service is unavailable',
  model_loading: 'AI is loading',
  model_warming: 'AI is warming up',
  model_warmup_failed: 'AI warm-up failed',
  model_worker_exited: 'AI worker stopped',
  model_http_error: 'AI request failed',
  model_invalid_response: 'AI returned an invalid result',
  model_status_missing: 'AI result status is missing',
  model_error_status: 'AI reported a processing error',
  model_instruction_missing: 'Inspection instruction is missing',
  model_invalid_box: 'AI returned invalid box coordinates',
  frame_capture_failed: 'A fresh camera image could not be captured',
  frame_context_invalid: 'Camera frame identity or dimensions are invalid',
  invalid_threshold: 'The inspection threshold is invalid',
  invalid_verdict_budget: 'The inspection deadline configuration is invalid'
});

export function interpretInspectionResult(result) {
  const reason = result.reason;
  if (Object.hasOwn(ERROR_REASONS, reason)) {
    return { outcome: 'ERROR', reasonCode: reason, reasonText: ERROR_REASONS[reason] };
  }
  const evaluated = EVALUATED_REASONS.has(reason);
  if ((evaluated || reason === 'manual_review_required') &&
      (result.reviewRequired === true || reason === 'manual_review_required') && result.status === 'reject') {
    return { outcome: 'REJECT', reasonCode: 'manual_review_required', reasonText: 'Human review is required',
      modelSuggestion: ['pass', 'reject'].includes(result.modelSuggestion) ? result.modelSuggestion.toUpperCase() : null };
  }
  const consistentVerdict = (result.status === 'pass' && reason === 'no_defect_detected') ||
    (result.status === 'reject' && reason === 'defect_detected');
  if (consistentVerdict && result.reviewRequired !== true) {
    return { outcome: result.status.toUpperCase(), reasonCode: reason,
      reasonText: result.status === 'pass' ? 'Passed the configured inspection criterion'
        : 'Defect coverage meets or exceeds the threshold' };
  }
  return { outcome: 'ERROR', reasonCode: 'unknown_result', reasonText: 'Inspection result could not be verified' };
}

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
});
const calendar = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', dateStyle: 'medium' });
const normalizeTarget = target => typeof target === 'string' ? target.trim().replace(/[.!?]+$/, '').trim() : null;

// Inspection history and transient boxes have independent lifetimes. This store
// is presentation only: it never issues control commands or changes a verdict.
export function createInspectionResultState({ ttlMs = 3000, now = Date.now } = {}) {
  const order = createDetectionOrderTracker();
  let last = null;
  let invalidated = false;
  let waitingReason = 'Waiting for the first inspection';
  let expectedCameraSession = null;
  let expectedTarget = null;
  let sourceUnconfirmed = false;
  let sourceWaitingReason = '';

  const invalidate = reason => {
    invalidated = true;
    if (reason) waitingReason = reason;
  };

  return {
    accept(result) {
      if (sourceUnconfirmed) return false;
      if (expectedCameraSession && result.sessionId !== expectedCameraSession) return false;
      if (expectedTarget && normalizeTarget(result.inspectionTarget) !== expectedTarget) return false;
      if (!order.accept(result)) return false;
      const receivedAt = now();
      const inspectedAt = typeof result.inspectedAt === 'string' && result.inspectedAt.trim()
        ? Date.parse(result.inspectedAt) : NaN;
      last = { ...interpretInspectionResult(result), receivedAt,
        backendVerdict: ['pass', 'reject'].includes(result.status) ? result.status.toUpperCase() : null,
        displayedAt: Number.isFinite(inspectedAt) ? inspectedAt : receivedAt,
        timeLabel: Number.isFinite(inspectedAt) ? 'Last inspected' : 'Received at',
        detectionCount: result.detections.length, sessionId: result.sessionId, sequence: result.sequence,
        observational: result.observational === true };
      invalidated = false;
      waitingReason = 'Waiting for next result';
      return true;
    },
    invalidate,
    setTarget(target) {
      expectedTarget = normalizeTarget(target);
      invalidate('Waiting for a result for the new target');
    },
    setCameraSession(session) {
      if (typeof session !== 'string' || !session) return false;
      sourceUnconfirmed = false;
      if (session === expectedCameraSession) return false;
      expectedCameraSession = session;
      if (last && last.sessionId !== session) {
        invalidate('Camera session changed; waiting for a new result');
        return true;
      }
      return false;
    },
    resetContext(source = 'remote') {
      // Keep ordering/retired sessions across source changes. A queued result
      // is not evidence that it belongs to the newly selected source.
      sourceUnconfirmed = true;
      expectedCameraSession = null;
      sourceWaitingReason = source === 'remote'
        ? 'Source changed; waiting for camera session confirmation'
        : 'Cannot verify this source; select Remote stream / n8n source for session confirmation';
      invalidate(sourceWaitingReason);
    },
    view() {
      const ageSeconds = last ? Math.max(0, Math.floor((now() - last.receivedAt) / 1000)) : null;
      const fresh = Boolean(last && !invalidated && now() - last.receivedAt < ttlMs);
      return {
        badge: fresh ? last.outcome : 'WAITING',
        tone: fresh ? last.outcome.toLowerCase() : 'waiting',
        historyText: last ? (fresh ? 'Current result' : `Previous result: ${last.outcome}`) : 'No inspection yet',
        timeText: last ? `${last.timeLabel}: ${clock.format(last.displayedAt)}` : 'No inspection received',
        dateTime: last ? new Date(last.displayedAt).toISOString() : '',
        dateText: last ? `${calendar.format(last.displayedAt)} (Asia/Bangkok)` : '',
        freshnessText: fresh ? 'Latest result' : sourceUnconfirmed ? sourceWaitingReason : waitingReason,
        ageText: last ? `${ageSeconds} s since receipt` : '',
        reasonText: last?.reasonText ?? 'Waiting for an AI inspection result',
        reasonCode: last?.reasonCode ?? '',
        backendText: last?.backendVerdict ? `Backend verdict: ${last.backendVerdict}` : '',
        detectionsText: last ? `${last.detectionCount} detection${last.detectionCount === 1 ? '' : 's'}` : 'No result',
        scopeText: last?.observational ? 'Observation only - no sorting command' : 'AI inspection result',
        suggestionText: last?.modelSuggestion ? `Model suggestion: ${last.modelSuggestion}` : '',
        frameText: last?.sessionId ? `Frame ${last.sessionId}:${last.sequence ?? '?'}` : ''
      };
    }
  };
}
