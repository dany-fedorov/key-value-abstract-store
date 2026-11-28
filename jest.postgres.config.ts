import type { Config } from '@jest/types';
import config from './jest.config';

const postgresConfig: Config.InitialOptions = {
  ...config,
  roots: ['<rootDir>/tests/postgres'],
  testPathIgnorePatterns: ['/node_modules/'],
};

export default postgresConfig;
