"""Never select a developer's Neon project during offline test collection."""
import os

os.environ["CAREERLENS_DB"] = "sqlite"
