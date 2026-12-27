"""The error for a request that Curve can explain."""


class Refused(Exception):
    """The request was not carried out. Its text goes back to Curve."""
