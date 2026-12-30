module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: 'src',
  testRegex: '.*\\.spec\\.ts$',
  transform: { '^.+\\.ts$': 'ts-jest' },
  collectCoverageFrom: [
    'app-logger.service.ts',
    'log-context.service.ts',
    'logger.config.ts',
    'generator/**/*.ts',
    '!generator/index.ts',
    '!generator/types.ts',
  ],
  coverageDirectory: '../coverage',
  coverageThreshold: {
    global: { branches: 75, functions: 80, lines: 80, statements: 80 },
  },
  testEnvironment: 'node',
};
