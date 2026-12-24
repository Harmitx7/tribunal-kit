import os
from .py_util import compute_value

# import fake_commented
DOC = """
import fake_in_docstring
def fake_fn():
    pass
"""

def run_pipeline():
    return os.name, compute_value()
