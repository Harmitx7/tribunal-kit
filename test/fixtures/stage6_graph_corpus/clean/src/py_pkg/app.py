from . import sib as s
from . import (
    sib_multi,
)

def call_sibs():
    return s.sib_fn() + sib_multi.multi_fn()
