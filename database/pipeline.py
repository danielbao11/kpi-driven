"""Shared database path for the existing upstream importer; no fallback writes."""
from .catalog import import_snapshot, validate
from .connection import connect
from .export import export_catalog


def ingest_and_export(snapshot, output):
    validate(snapshot)
    with connect() as conn:
        result = import_snapshot(conn, snapshot)
        count = export_catalog(output, conn)
    return result, count
