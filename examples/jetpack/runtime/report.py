"""Show runtime library names without loading or executing the libraries."""
from ctypes.util import find_library

for library in ("cudart", "nvinfer"):
    print(library, find_library(library) or "not found on the library path")
