"""Keeps Windows from going to sleep while the calling program runs. No setting is changed."""
import ctypes
import sys


def stay_awake():
    if sys.platform == "win32":
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)  # until this program ends
