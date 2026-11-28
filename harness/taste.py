"""Taste cards. A card is a point of view: principles plus a 'never' list, over a shared craft layer.

The router step picks one card per brief (or --taste forces one). Every generator and judge prompt
gets the same card, so the taste steers both what is made and what wins.
"""

CRAFT = [
    "One clear focal point per frame.",
    "Composition with a readable hierarchy: the eye knows where to go first.",
    "One palette, one lens language and one lighting plan across every shot.",
    "No artefacts: no warped hands or faces, melted objects, garbled text or broken physics.",
    "Motion is motivated and smooth: every camera move has a reason.",
]

CARDS = {
    "stop-the-scroll": {
        "for": "content whose job is to grab attention in a feed",
        "principles": [
            "One bold idea that reads in under a second.",
            "A hook in the first two seconds: an image the viewer has not seen before.",
            "Strong contrast in colour, scale or speed between shots.",
            "Escalate: every shot raises the stakes of the one before.",
            "End on a payoff that reframes the opening.",
        ],
        "never": [
            "slow fade-in openings",
            "generic b-roll",
            "muted beige palettes",
            "talking heads",
            "product turntables",
        ],
    },
    "earn-trust": {
        "for": "content whose job is to make a product feel credible and well made",
        "principles": [
            "Restraint: fewer, longer, calmer shots.",
            "Honest material detail: real textures, real wear, real light.",
            "Show the product doing its job, do not claim it.",
            "Natural light and a still or slow camera.",
            "Quiet confidence in the sound: room tone and real sounds over hype music.",
        ],
        "never": [
            "gimmicks",
            "glitch or neon effects",
            "fake smiles",
            "hype slogans",
            "lens flares for their own sake",
        ],
    },
    "delight": {
        "for": "content whose job is to make people smile and remember the brand",
        "principles": [
            "Warmth and wit: a small joke that pays off by the end.",
            "Tactile, handmade texture: things you want to touch.",
            "A character or object with a personality.",
            "A surprise in the turn shot.",
            "Colour that feels joyful, not corporate.",
        ],
        "never": [
            "cynicism",
            "cold corporate gloss",
            "stock lifestyle shots",
            "cheesy puns",
            "crowds of smiling people",
        ],
    },
}


def render(name: str) -> str:
    card = CARDS[name]
    lines = [f"Taste card: {name} ({card['for']})", "Craft (always):"]
    lines += [f"- {p}" for p in CRAFT]
    lines += ["Point of view:"] + [f"- {p}" for p in card["principles"]]
    lines += ["Never: " + "; ".join(card["never"]) + "."]
    return "\n".join(lines)
