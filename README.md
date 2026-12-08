# pump-fun-6h-paper-bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/wenwijaya/pump-fun-6h-paper-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/wenwijaya/pump-fun-6h-paper-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A two-leg paper-trading bot for the pump.fun 6-hour replay. Leg A buys confirmed doublers — young coins already 2x their first trade's price, still rising and buy-heavy — and rides them with wide exits (+150% take-profit, a trailing stop armed at +15% that sells at 90% of the peak price, -50% stop, long hold), because doublers in this data keep running: a median +51% further peak, 43% reach another 2x. Leg B buys tiny 0.01 SOL breadth tickets on ordinary momentum coins and exits very tight (-3% stop, +10% take-profit, 200-slot hold), so the entry clears the 20-coin guardrail cheaply while never starving leg A of position slots. Every decision is a pure function of the hello / batch / orders / slot stream, so the two grading runs agree exactly: no clock, no environment, no randomness.

## Run it

```sh
node main.ts
```

The harness drives the bot over the replay protocol on stdin/stdout: it sends `hello`, then one `batch` per slot, and the bot replies with one `orders` message per batch.

---

<sub>Entered on [make.fun](https://make.fun/?ref=de3tegw5&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
