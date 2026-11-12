import {defineConfig} from 'vitest/config';
export default defineConfig({test:{include:['leaderboard/frontend/**/*.test.ts'],exclude:['**/*.spec.ts'],environment:'node'}});
