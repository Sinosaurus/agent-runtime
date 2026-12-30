module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: 'src',
  testRegex: '.*\\.spec\\.ts$',
  transform: { '^.+\\.ts$': 'ts-jest' },
  testPathIgnorePatterns: ['\\.e2e-spec\\.ts$', '\\.integration-spec\\.ts$'],
  collectCoverageFrom: [
    'modules/**/*.service.ts',
    'modules/agent/**/*.ts',
    'modules/mcp/**/*.ts',
    '!modules/**/__tests__/**',
  ],
  coverageDirectory: '../coverage',
  coverageThreshold: {
    global: { branches: 75, functions: 80, lines: 80, statements: 80 },
  },
  testEnvironment: 'node',
};
