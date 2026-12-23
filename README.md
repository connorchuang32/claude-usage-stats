# claude-usage-stats

See how close you are to your Claude limits, when you'll run out at the pace you're going, and which projects are using them up.

![Limits page](docs/limits.png)

The screenshots in this README use made-up sample data, not anyone's real usage.

I used to see a summary of my recent usage every time I opened a new session in Claude Code, and when I couldn't find it anymore, I built this mod to put it back next to my chat. The first version was a heat map and some fun facts. This one answers the question I actually have in the middle of a long day of work: am I about to hit my limit, and what's using it up?

## What you get

Type `/usage-stats` and a small pane opens beside your chat. It shows each of your limits (5-hour, weekly, and any weekly limit for a single model), when each one runs out or resets, the projects using the most of it, and what this session, today and the last 30 days would cost at API prices. The "Open dashboard" button opens the full page in your browser:

- **Limits:** how much you've used, a chart of how it climbed, and a dotted line for where it's heading. Click a project to see its share of the climb.
- **Projects** and **Models:** cost or tokens per day, compared with the period before, plus your biggest sessions and where the cost goes (rereading the conversation, saving it, or writing replies).
- **Sessions:** every session you've had, with search and sorting. Pick one to see its cost by model and copy the command that resumes it.
- **History:** a calendar of every day. Click a day to see which sessions ran and at what time.
- **Wrapped:** a card with your totals, top models and streak that you can save as an image. It leaves out project names, and the cost only shows if you turn it on.

![Projects page](docs/projects.png)

![History page](docs/history.png)

![Wrapped page](docs/wrapped.png)

## Install

In the desktop app, click + next to the prompt box, then Plugins, then Add marketplace and enter `connorchuang32/claude-usage-stats`, then Add plugin.

In a terminal session:

```
/plugin install usage-stats --marketplace connorchuang32/claude-usage-stats
```

From a shell:

```
claude plugin install usage-stats --marketplace connorchuang32/claude-usage-stats
```

Then run `/usage-stats`.

## Before you start

- It needs `python3`, and nothing else to install.
- The first time, it reads all of your session files, which can take a few minutes if you have a lot of them (mine took about two). You can open the dashboard while it fills in. After that it only reads what's new.
- I built and tested this on a Mac. I haven't tried Linux, and I don't expect it to work on Windows.

## Privacy

Everything stays on your computer. The mod reads your session files and keeps token counts, times, session titles, tool names, folder names and branch names in a small database at `~/.claude/usage-stats`. It doesn't keep your prompts or Claude's replies. The dashboard is a page your own computer serves to itself (at `127.0.0.1`), so other devices can't open it, and it loads nothing from the internet. It shuts itself off after 12 hours without a visit.

To remove everything it saved, run `python3 engine/usage.py stop` from the mod's folder and delete `~/.claude/usage-stats`.

## About the numbers

- **Limits** come from Claude Code itself. It only gives the current percentage, so the mod saves each reading, and the chart gets more exact the longer you use it.
- **What's using it** is an estimate. When a limit goes up, the mod splits the increase across the sessions that were running, by what each one cost. If it goes up while nothing is running, that shows as "Not on this Mac" (Claude on the web or your phone counts toward the same limits).
- **Cost** is an estimate too: what the same tokens would cost at Anthropic's published API prices, which I last checked on December 23, 2026. If you're on a Claude plan, it isn't what you pay.
- **Totals won't match `/stats`.** A reply that Claude Code writes over several lines counts once here, and so does a conversation you forked.

## Try it with sample data

```
python3 tests/sample.py sample
USAGE_STATS_LOGS=sample/logs USAGE_STATS_HOME=sample/db python3 engine/usage.py open
```

## License

MIT, see [LICENSE](LICENSE).
