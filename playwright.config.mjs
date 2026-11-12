import {defineConfig} from '@playwright/test';

export default defineConfig({
    testDir: './leaderboard/frontend',
    testMatch: ['**/*.spec.mjs', '**/*.spec.ts'],
    workers: 1,
    reporter: 'list',
    use: {baseURL: 'http://127.0.0.1:8771', viewport: {width: 1440, height: 1000}},
    webServer: {
        command: 'uv run --frozen python -m leaderboard.serve --phase local --port 8771 --no-browser',
        url: 'http://127.0.0.1:8771',
        reuseExistingServer: false,
    },
});
