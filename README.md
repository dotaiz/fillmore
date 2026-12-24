# Fillmore

A browser extension that helps you find jobs and fill in job applications from your resume.

It runs entirely in your browser. There is no Fillmore server and no account.

- **Find jobs** by title, place, remote and age, or straight from your profile.
- **Watch company job boards** (Greenhouse, Lever, Ashby).
- **Fill applications:** Fillmore suggests an answer for each question, you review, then it fills. You always submit yourself.

Job search works with no key. Reading your resume, suggesting form answers and ranking jobs need your own Anthropic or OpenAI API key. Jobs in your own city need a free [Adzuna](https://developer.adzuna.com/) key.

## Run it

You need a Chromium browser (Chrome, Edge, Brave, Arc).

**Option 1: download.** Get `fillmore-extension.zip` from the [releases page](https://github.com/dotaiz/fillmore/releases) and unzip it.

**Option 2: build it.** Needs Node 22.18 or newer.

```sh
git clone https://github.com/dotaiz/fillmore.git
cd fillmore
npm install
npm run build
```

## Load it

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the unzipped folder, or `dist/extension` if you built it.
4. Click the Fillmore icon in the toolbar. The side panel opens.

After pulling new code, run `npm run build` again and press the reload arrow on the Fillmore card at `chrome://extensions`.

## Use it

1. **Profile:** add your resume (PDF) and your title and skills.
2. **Jobs:** press **Find jobs**. Leave the keywords empty to match your profile.
3. **Answers:** save answers a resume cannot give, such as work authorization.
4. **Apply:** on an application page, press **Suggest answers for this page**, review, then **Fill the ticked answers**.
5. **Settings:** add your keys here. They are optional.

## What Fillmore will not do

- Submit an application.
- Read or type passwords, or sign in for you.
- Tick a consent box.
- Guess answers about work authorization, pay or self-identification. It uses only what you saved.
- Log in to or scrape LinkedIn or Google. It gives you search links instead.

## Privacy

Your data stays in your browser. It is sent only to the services you set up, with your own keys. See [PRIVACY.md](PRIVACY.md).

## Limits

- The free feeds are mostly remote jobs. Add an Adzuna key for local jobs.
- Form filling is tested on Greenhouse, Lever and Ashby pages. Multi-page flows such as Workday are not handled.
- Firefox and Safari are not supported.

## Develop

```sh
npm run typecheck
npm test            # unit tests
npm run test:e2e    # browser test; first time: npx playwright install chromium
npm run package     # builds dist/fillmore-extension.zip
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Licence: [MIT](LICENSE).
