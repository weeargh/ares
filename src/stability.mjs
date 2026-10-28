import { formatScoreWithLevel, getRatingForScore } from "./ratings.mjs";

// Combines several independently finalized LLM judgments of the same evidence.
// Disagreement is evidence of ambiguity, so it lowers confidence and, when
// large, the score itself.

export const SPREAD_CONFIDENCE_DROP = 1.0;
export const SPREAD_SCORE_FLOOR = 2.0;

const CONFIDENCE_ORDER = ["Low", "Medium", "High"];

export function aggregateAssessments(assessments) {
  if (!Array.isArray(assessments) || assessments.length === 0) {
    throw new Error("aggregateAssessments needs at least one assessment");
  }
  if (assessments.length === 1) return assessments[0];

  const base = assessments[Math.floor(assessments.length / 2)];
  const scores = assessments.map((assessment) => assessment.overallScore);
  const overallSpread = Math.max(...scores) - Math.min(...scores);
  const appliedCaps = [...base.appliedCaps];

  const categories = base.categories.map((category) => {
    const runScores = assessments.map(
      (assessment) =>
        assessment.categories.find((entry) => entry.code === category.code)
          ?.score ?? category.score,
    );
    return {
      ...category,
      score: median(runScores),
      runScores,
      spread: Math.max(...runScores) - Math.min(...runScores),
    };
  });

  let overallScore = median(scores);
  // Never let aggregation lift a score above what every run's gates allowed.
  overallScore = Math.min(overallScore, Math.max(...scores));
  let confidence = lowest(
    assessments.map((assessment) => assessment.confidence),
  );

  if (overallSpread >= SPREAD_SCORE_FLOOR) {
    overallScore = Math.min(...scores);
    confidence = "Low";
    appliedCaps.push(
      `Runs disagreed by ${overallSpread.toFixed(1)} points; using the lowest run score and Low confidence.`,
    );
  } else if (overallSpread >= SPREAD_CONFIDENCE_DROP) {
    confidence = downgrade(confidence);
    appliedCaps.push(
      `Runs disagreed by ${overallSpread.toFixed(1)} points; confidence lowered to ${confidence}.`,
    );
  }

  const taskCeiling = lowestCeiling(
    assessments.map((assessment) => assessment.taskCeiling),
  );

  return {
    ...base,
    overallScore,
    scoreLabel: formatScoreWithLevel(overallScore, base.evidenceLevel),
    rating: getRatingForScore(overallScore),
    confidence,
    taskCeiling,
    categories,
    appliedCaps: [...new Set(appliedCaps)],
    stability: {
      runs: assessments.length,
      scores,
      overallSpread,
      unstableCategories: categories
        .filter((category) => category.spread >= SPREAD_CONFIDENCE_DROP)
        .map((category) => category.code),
    },
  };
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const value =
    sorted.length % 2 === 1
      ? sorted[middle]
      : (sorted[middle - 1] + sorted[middle]) / 2;
  // Round down to the 0.5 grid so an even split never rounds up.
  return Math.floor(value * 2) / 2;
}

function lowest(confidences) {
  return confidences.reduce((current, value) =>
    CONFIDENCE_ORDER.indexOf(value) < CONFIDENCE_ORDER.indexOf(current)
      ? value
      : current,
  );
}

function downgrade(confidence) {
  return CONFIDENCE_ORDER[
    Math.max(0, CONFIDENCE_ORDER.indexOf(confidence) - 1)
  ];
}

function lowestCeiling(ceilings) {
  const order = ["localized", "cross-module", "operational", "autonomous"];
  return ceilings.reduce((current, value) =>
    order.indexOf(value) < order.indexOf(current) ? value : current,
  );
}
