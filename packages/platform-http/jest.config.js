module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: 'src',
  testRegex: '.*\\.spec\\.ts$',
  transform: { '^.+\\.ts$': 'ts-jest' },
  collectCoverageFrom: [
    'configure-http-application.ts',
    'common/audit/**/*.ts',
    'common/auth/**/*.ts',
    'common/dto/pagination.dto.ts',
    'common/errors/**/*.ts',
    'common/http/**/*.ts',
    'health/**/*.ts',
  ],
  coverageDirectory: '../coverage',
  coverageThreshold: {
    global: { branches: 75, functions: 80, lines: 80, statements: 80 },
  },
  testEnvironment: 'node',
};
