/**
 * Pure step-to-action resolver for Today's "今日の1手" primary CTA (P0-3).
 * Never falls back to pack.units[0] when unitId is missing; missing unitId returns a disabled error action.
 */

const UNIT_STEP_KINDS = new Set([
  'visual',
  'guide',
  'quiz',
  'subject_b',
  'mock_review',
  'review_wrong',
  'final_review_only',
]);

export function resolveStepAction(step) {
  if (!step || typeof step !== 'object') {
    return {
      type: 'error',
      disabled: true,
      ctaLabel: '▶ はじめる',
      reason: 'missing_step',
    };
  }

  const kind = step.kind;

  if (kind === 'keypoints') {
    return {
      type: 'navigate',
      path: '/keypoints',
      disabled: false,
      ctaLabel: '▶ 要点を見る',
    };
  }

  if (kind === 'mock') {
    const subject = step.subject === 'B' ? 'B' : 'A';
    const totalParts = Number(step.totalParts) || (subject === 'A' ? 3 : 4);
    const questions = Number(step.questions) || (subject === 'A' ? 20 : 5);
    const round = step.round === 2 ? 2 : 1;
    const part = step.part === 'all' ? 'all' : Number(step.part) || 1;
    return {
      type: 'open_mock_sheet',
      disabled: false,
      ctaLabel: '▶ 公開問題を解く',
      mock: {
        subject,
        round,
        part,
        totalParts,
        questions,
        title:
          step.label ||
          `公開問題 科目${subject}（${part}/${totalParts}・${questions}問）`,
      },
    };
  }

  if (kind === 'review') {
    const unitIds = Array.isArray(step.unitIds) && step.unitIds.length > 0
      ? step.unitIds.slice()
      : Array.isArray(step.reviewUnitIds) && step.reviewUnitIds.length > 0
        ? step.reviewUnitIds.slice()
        : step.unitId
          ? [step.unitId]
          : [];
    const unitId = unitIds[0] || null;
    if (!unitId) {
      return {
        type: 'error',
        disabled: true,
        ctaLabel: '▶ 復習をはじめる',
        reason: 'missing_unit_id',
      };
    }
    const questionIds = Array.isArray(step.questionIds) ? step.questionIds.slice() : [];
    return {
      type: 'start_review',
      disabled: false,
      ctaLabel: '▶ 復習をはじめる',
      unitId,
      unitIds,
      reviewUnitIds: unitIds,
      questionIds,
      label: step.label || `復習 ${questionIds.length || unitIds.length}問（${unitIds.length}単元）`,
    };
  }

  if (UNIT_STEP_KINDS.has(kind)) {
    if (!step.unitId) {
      return {
        type: 'error',
        disabled: true,
        ctaLabel: '▶ はじめる',
        reason: 'missing_unit_id',
      };
    }
    return {
      type: 'start_unit',
      disabled: false,
      ctaLabel: '▶ はじめる',
      unitId: step.unitId,
      questionIds: Array.isArray(step.questionIds) ? step.questionIds : null,
    };
  }

  return {
    type: 'error',
    disabled: true,
    ctaLabel: '▶ はじめる',
    reason: `unknown_step_kind:${String(kind)}`,
  };
}
