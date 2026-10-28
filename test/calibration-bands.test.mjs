import assert from "node:assert/strict";
import test from "node:test";

import { checkBands, scoreArchetypes } from "../scripts/calibrate.mjs";

test("calibration archetypes stay inside their expected bands and orderings", () => {
  const failures = checkBands(scoreArchetypes());
  assert.deepEqual(failures, []);
});
