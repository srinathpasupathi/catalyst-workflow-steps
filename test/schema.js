'use strict';

// The three tables from the README.
const int = { type: 'int' };
module.exports = {
  WorkflowRuns: {
    run_id: { max: 32, unique: true, mandatory: true },
    start_key: { max: 64, unique: true, mandatory: true },
    version_no: { type: 'int', mandatory: true },
    input_hash: { max: 64, mandatory: true },
    input_text: { max: 10000, mandatory: true },
    state: { max: 10, mandatory: true },
    created_at: int,
    finished_at: int
  },
  WorkflowMarks: {
    mark_key: { max: 60, unique: true, mandatory: true },
    run_id: { max: 32, mandatory: true },
    kind: { max: 10, mandatory: true },
    n: int,
    token: { max: 36, mandatory: true },
    marked_at: int,
    beat_at: int,
    ended_at: int,
    data_text: { max: 10000 }
  },
  DemoSystems: {
    op_key: { max: 60, unique: true, mandatory: true },
    run_id: { max: 32, mandatory: true },
    system_name: { max: 20, mandatory: true },
    details: { max: 1000 },
    state: { max: 10, mandatory: true }
  }
};
