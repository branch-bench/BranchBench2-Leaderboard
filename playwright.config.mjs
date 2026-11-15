import {defineConfig} from '@playwright/test';

export default defineConfig({
    testDir: './leaderboard/frontend',
    testMatch: ['**/*.spec.mjs', '**/*.spec.ts'],
    workers: 1,
    reporter: 'list',
    // Keep a trace of each failed test, so an intermittent failure shows its network log, console and page state.
    use: {baseURL: 'http://127.0.0.1:8771', viewport: {width: 1440, height: 1000}, trace: 'retain-on-failure'},
    webServer: {
        command: 'uv run --frozen python -m leaderboard.serve --phase local --port 8771 --no-browser',
        url: 'http://127.0.0.1:8771',
        reuseExistingServer: false,
    },
});
