"""Expert cards. An expert is a medium plus a shot grammar: how the film is made, not what it believes.

The taste card (taste.py) is the point of view. The expert card is a second axis next to it.
With --expert auto the spec step names 2 experts, the 3 concepts are shared between them, and the
judge's pick decides the expert of the run. With --expert <name> all 3 concepts use that card.
If a taste card and an expert card conflict, the taste card's "never" list wins.
"""

EXPERTS = {
    "product-cinema": {
        "for": "A physical product where material, build or taste is the story.",
        "medium": "Photoreal live action. Macro lens work, real materials, one motivated light source, shallow depth of field.",
        "grammar": "Hook: a macro detail that hides what the product is. Turn: the product at work in a real hand or place. Payoff: one hero frame.",
        "never": [
            "turntables",
            "a product that floats in a void",
            "white studio sweeps",
        ],
    },
    "handmade-animation": {
        "for": "Software, a service or an abstract benefit. Brands with a playful voice.",
        "medium": "Stop-motion look. Clay, felt, paper or card on a miniature set. Visible fingerprints and seams. Motion that steps slightly.",
        "grammar": "Hook: a small character or object with a problem. Turn: a transformation made from the material itself. Payoff: a last small joke.",
        "never": [
            "a glossy 3D render look",
            "photoreal humans",
            "more than two characters in a shot",
        ],
    },
    "human-documentary": {
        "for": "A product that changes one moment in the day of a person. Briefs about trust or community.",
        "medium": "Observational live action. Handheld camera, available light, one person, hands and faces, real rooms with wear.",
        "grammar": "Hook: the moment before. Turn: the moment of use, held in one take. Payoff: the quiet moment after.",
        "never": [
            "speech to camera",
            "posed smiles",
            "groups",
            "slow-motion hero shots",
        ],
    },
    "surreal-metaphor": {
        "for": "A brief with one benefit that one impossible image can show.",
        "medium": "A photoreal picture of an unreal event. One rule of the world breaks (scale, gravity or material) and all else stays ordinary.",
        "grammar": "Hook: the ordinary world. Turn: the rule breaks. Payoff: the world after the break, with the product as the cause.",
        "never": [
            "more than one broken rule",
            "dream haze",
            "strangeness with no link to a product truth",
        ],
    },
    "graphic-set": {
        "for": "Design, fashion, sport and music brands. Products with a strong shape or colour.",
        "medium": "Built sets in flat blocks of 2 or 3 colours. Symmetrical frames, hard light, locked camera, objects or bodies that move in a pattern.",
        "grammar": "Hook: a pattern. Turn: one element breaks the pattern. Payoff: the pattern resolves around the product.",
        "never": [
            "gradients",
            "handheld camera",
            "busy backgrounds",
            "typography in a shot (the end card carries the words)",
        ],
    },
}


def render(name: str) -> str:
    card = EXPERTS[name]
    return "\n".join(
        [
            f"Expert card: {name} ({card['for']})",
            f"Medium: {card['medium']}",
            f"Shot grammar (shot 1, shot 2, shot 3): {card['grammar']}",
            "Never: " + "; ".join(card["never"]) + ".",
            "If this card conflicts with the taste card, the taste card's never list wins.",
        ]
    )


def menu() -> str:
    return "\n".join(f"- {name}: {card['for']}" for name, card in EXPERTS.items())


def choose(names) -> list[str]:
    """The valid, distinct expert names from a model answer, at most 2, in the model's order."""
    if not isinstance(names, list):
        return []
    out = []
    for n in names:
        n = str(n).strip()
        if n in EXPERTS and n not in out:
            out.append(n)
    return out[:2]


SPEC_ADD = """Also route the brief to 2 different experts from this menu. An expert is a medium and a shot grammar. Choose the 2 that fit the product and the job best, and that differ from each other:
{menu}
Add these keys to the JSON object: "experts": ["", ""], "experts_reason": "one line"."""

EXPAND_ADD = """Expert cards for this brief:

{cards}

Each concept names one expert: add "expert": "<name>" to each concept. {share}The style bible follows the medium of the concept's expert, and the 3 shots follow its shot grammar."""


def spec_add() -> str:
    return SPEC_ADD.format(menu=menu())


def expand_add(names: list[str]) -> str:
    share = (
        "Each expert has at least one concept. "
        if len(names) > 1
        else "All concepts use this expert. "
    )
    return EXPAND_ADD.format(cards="\n\n".join(render(n) for n in names), share=share)
