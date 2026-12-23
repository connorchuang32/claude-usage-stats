"""What a request would cost at Anthropic's published API prices."""
import json
import os
import re

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "prices.json")) as fh:
    TABLE = json.load(fh)

VERSION = json.dumps(TABLE, sort_keys=True)


def model_key(model):
    """claude-haiku-4-5-20251001 and claude-opus-5-5[1m] price as their base model."""
    return re.sub(r"(\[.*\])?$", "", re.sub(r"-\d{8}(?=$|\[)", "", model or ""))


def is_priced(model):
    return model_key(model) in TABLE["models"]


def cost(model, inp, out, read, w5m, w1h, searches=0, fast=0, us=0):
    key = model_key(model)
    rates = TABLE["models"].get(key)
    if rates is None:
        return 0.0
    tier = TABLE["long_prompt"].get(key)
    if tier and inp + read + w5m + w1h > tier["over"]:
        rates = tier["rates"]
    total = (inp * rates[0] + out * rates[1] + read * rates[2] + w5m * rates[3] + w1h * rates[4]) / 1e6
    if fast:
        total *= TABLE["fast_multiplier"]
    if us:
        total *= TABLE["us_multiplier"]
    return total + searches * TABLE["web_search_each"]
