"""Curve's control surface for Ableton Live 12.4 or later. It carries out Curve's requests inside Live."""


def create_instance(c_instance):
    """Live calls this when Curve is chosen as a Control Surface, and again for each Set that is opened."""
    from .script import CurveScript

    return CurveScript(c_instance)
