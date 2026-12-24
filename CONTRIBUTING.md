# Contributing

Thanks for helping.

1. Open an issue first for anything larger than a small fix.
2. Fork, branch, and make your change.
3. Run the checks:

   ```sh
   npm run typecheck
   npm test
   npm run test:e2e
   ```

4. Open a pull request that says what changed and why.

## Rules

- Keep it simple. No new dependency without a good reason.
- No server, no tracking, no analytics.
- Fillmore never submits a form, never touches passwords, and never ticks consent boxes.
- Never commit keys, resumes or other personal data. Use made-up data in tests.
