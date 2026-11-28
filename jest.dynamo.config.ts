import type { Config } from '@jest/types';
import config from './jest.config';

const dynamoConfig: Config.InitialOptions = {
  ...config,
  roots: ['<rootDir>/tests/dynamo'],
  testPathIgnorePatterns: ['/node_modules/'],
};

export default dynamoConfig;
