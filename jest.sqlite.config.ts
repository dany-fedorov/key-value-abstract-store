import type { Config } from '@jest/types';
import config from './jest.config';

const sqliteConfig: Config.InitialOptions = {
  ...config,
  roots: ['<rootDir>/tests/sqlite'],
  testPathIgnorePatterns: ['/node_modules/'],
};

export default sqliteConfig;
