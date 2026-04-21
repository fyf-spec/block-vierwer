import { runSmokeTests } from './smoke.test';

export async function run(): Promise<void> {
  await runSmokeTests();
}
