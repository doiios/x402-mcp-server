/** @type {import('jest').Config} */
module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  testMatch: ["**/__tests__/**/*.test.ts"],
  moduleNameMapper: {
    "^(\\.{1,2}/.*)\\.js$": "$1",
  },
  collectCoverageFrom: ["src/middleware/x402.ts"],
  coverageThreshold: {
    "src/middleware/x402.ts": {
      functions: 70,
      lines: 80,
      statements: 80,
    },
  },
};
