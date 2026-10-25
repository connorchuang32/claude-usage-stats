# claude-usage-stats

Your Claude Code usage stats as a heat map in the desktop app, plus a Spotify Wrapped style card you can save and share.

![Usage dashboard overview](docs/overview.png)

The screenshots in this README use made-up sample data, not anyone's real usage.

I used to see a summary of my recent usage every time I opened a new session: a calendar heat map of how many tokens I used each day, with totals for the last 7 days, the last 30 days, and all time. I couldn't find it anymore, and it turns out the screen is still there, it's just tucked behind `/stats` in the terminal version of Claude Code. I wanted it sitting right next to my chat in the desktop app, so I built it as a Claude Code mod. Type `/usage-stats` and a dashboard opens in a side pane.

## What you get

The dashboard has four tabs, a 7d / 30d / 90d / All switch, and a chip for every model so you can turn one on or off and watch everything redraw.

- **Overview:** a big heat map of tokens per day (hover a day to see which models you used), plus total tokens, sessions, active days, your current streak and a few fun facts (biggest day, longest session, how many Harry Potters your prompts and replies add up to, your peak hour).
- **Trends:** daily bars stacked by model, with a dashed 7-day average. All time switches to weekly bars.
- **Models:** a donut and ranked bars for your usage history by model, a split of cache read, cache write, input and output tokens, and a 24-hour chart of when you work.
- **Wrapped:** a year-in-review card with your top models, biggest day and peak hour. A button saves it as an SVG to your Downloads folder (or just screenshot it).

![Token trend and model mix](docs/trends-models.png)

![Year-in-review card](docs/wrapped.png)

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

Then run `/usage-stats` in the desktop app.

## Before you start

- The dashboard reads `~/.claude/stats-cache.json`, the file the terminal `/stats` command keeps up to date. If you've never run `/stats`, open `claude` in a terminal, type `/stats` once, and then come back.
- The latest days aren't in that file yet, so when you open the dashboard it scans your session files for anything newer. That takes about 5 to 10 seconds and needs `python3` (macOS ships with one). The footer tells you whether you're looking at live numbers or just the cache.
- I built and tested this on a Mac. It should work anywhere the desktop app runs, but I haven't tried Windows or Linux.

## Privacy

Everything stays on your computer. The scan opens your session files to read the model name, token counts and timestamps, and nothing else is kept or sent anywhere. The "Save card" button writes one file, `claude-code-wrapped.svg`, to your Downloads folder.

## About the numbers

The scan counts tokens the same way `/stats` does, so totals match. For the newest days they can still land a few percent off what the terminal shows, since the cache and your session files don't always agree.

## Limits

- Charts react to hovering, but you can't click inside them. The tabs, range buttons and model chips are the clickable parts.
- The hour-of-day chart is all time only, because the cache doesn't break hours down by day.
- There's no dollar estimate. I didn't want to guess at prices.
- In a terminal session the mod shows a short note instead of charts, since the terminal can't draw them.
- A mod can't add a button to the app's sidebar, so the slash command is the way in.

## License

MIT, see [LICENSE](LICENSE).
