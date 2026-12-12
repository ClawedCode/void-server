const common = {
  require: ['tests/e2e/support/**/*.js', 'tests/e2e/steps/**/*.js'],
  format: [
    'progress-bar',
    'html:tests/e2e/reports/cucumber-report.html',
    'json:tests/e2e/reports/cucumber-results.json',
  ],
  formatOptions: {
    snippetInterface: 'async-await',
  },
  failFast: true,
  tags: 'not @wip',
};

// Scenarios the nightly API job runs (scripts/test-e2e-api.js): API-only, against a lite-mode server
// with a fresh data dir, so nothing that needs a browser, Neo4j, IPFS, Docker or a route lite mode
// does not mount (@not-lite).
const API_TAGS = '@api and not (@wip or @pending or @ui or @automation or @not-lite or @requires-neo4j or @requires-ipfs or @requires-docker or @docker)';

const native = {
  ...common,
  paths: ['tests/e2e/features/**/*.feature'],
  worldParameters: {
    appUrl: 'http://localhost:4420',
    environment: 'native',
  },
};

module.exports = {
  default: native,
  docker: {
    ...common,
    paths: ['tests/e2e/features/**/*.feature'],
    worldParameters: {
      appUrl: 'http://localhost:4430',
      environment: 'docker',
    },
  },
  // Run every selected scenario so one failure doesn't hide the rest
  api: { ...native, failFast: false, tags: API_TAGS },
};
