"""Feed the Viva-shaped Cowork pages from the Graph credit API first.

VivaCreditMetrics gains one step, __VivaCreditMetricsApiFirst. From the first
API week on, completed Sunday-Saturday weeks of 'Copilot Credit User Service'
replace the Viva weeks they cover. Viva keeps the earlier history and supplies
each person's policy limits and org attributes from their latest Viva row.

The step reads no data source itself (only other queries), adds no column, and
returns Viva unchanged when the API table is empty. Only the VivaCreditMetrics
expression in DataModelSchema, its UnappliedChanges copy and the two .m sources
change.
"""

import argparse
import copy
import sys
from pathlib import Path

from fix_limit_and_token_measures import TEMPLATES, publish
from fix_pbit_defaults import layout_for
from fix_viva_query_org import Package, require

NAME = "VivaCreditMetrics"
MARKER = "__VivaCreditMetricsApiFirst"
HERE = Path(__file__).resolve().parent
SOURCES = [HERE / "viva_query_org" / f"{NAME}.m", HERE / "fabric_query_org" / f"{NAME}.m"]

ANCHOR = """    ServiceNameLabelled = Table.TransformColumns(
        __VivaCreditMetricsUnlabelled,"""

STEP = r"""    // API first: completed Graph Cost Management weeks (Sunday to Saturday, UTC) replace the
    // Viva weeks they cover, from the first API week on. Viva keeps earlier history and gives
    // each person's limits and org attributes from their latest Viva row. A partial first API
    // week is used only when Viva has no data for it. No data source is read in this step.
    __VivaCreditMetricsApiFirst =
        let
            Viva = __VivaCreditMetricsUnlabelled,
            Columns = Table.ColumnNames(Viva),
            Fold = (v as any) as nullable text =>
                if v = null then null
                else let t = Text.Lower(Text.Trim(Text.From(v))) in if t = "" then null else t,
            Loaded = try Table.Buffer(Table.SelectRows(#"Copilot Credit User Service",
                each [Date] <> null and Fold([UserId]) <> null and [ConsumedQuantity] <> null)) otherwise null,
            Dates = if Loaded = null then {} else List.Buffer(Loaded[Date]),
            ApiStart = List.Min(Dates),
            ApiLatest = List.Max(Dates),
            Today = Date.From(DateTimeZone.RemoveZone(DateTimeZone.UtcNow())),
            AsOf = try List.Max(List.Transform(
                List.Select(#"Copilot Credit Balance"[AsOfUTC], each _ <> null and Text.Length(_) >= 10),
                each Date.FromText(Text.Start(_, 10), [Format="yyyy-MM-dd", Culture="en-US"]))) otherwise null,
            CollectedThrough = List.Max(List.RemoveNulls({ApiLatest, if AsOf = null then null else Date.AddDays(AsOf, -1)})),
            FirstWeek = if ApiStart = null then null else Date.StartOfWeek(ApiStart, Day.Sunday),
            VivaLatest = List.Max(List.RemoveNulls(Table.Column(Viva, "MetricDate"))),
            Cutover =
                if FirstWeek = null then null
                else if VivaLatest = null or VivaLatest < FirstWeek or ApiStart = FirstWeek then FirstWeek
                else Date.AddDays(FirstWeek, 7),
            Weeks = if Cutover = null then null else Table.AddColumn(Table.AddColumn(Loaded,
                "__Week", each Date.StartOfWeek([Date], Day.Sunday), type date),
                "__User", each Fold([UserId]), type text),
            Rows = if Weeks = null then null else Table.SelectRows(Weeks, each [Date] >= Cutover
                and Date.AddDays([__Week], 6) <= CollectedThrough and Date.AddDays([__Week], 7) <= Today),
            Weekly = if Rows = null then null else Table.Buffer(Table.Group(Rows, {"__Week", "__User", "ServiceId"}, {
                {"CreditsUsed", each List.Sum([ConsumedQuantity]), type number},
                {"SessionCount", each
                    let s = List.RemoveNulls([SessionCount]) in if List.IsEmpty(s) then null else Number.Round(List.Sum(s)),
                    type nullable number},
                {"Upn", each List.Max(List.RemoveNulls(List.Transform([UserPrincipalName],
                    each if Fold(_) = null then null else Text.Trim(Text.From(_))))), type nullable text}
            })),
            LastWeek = if Weekly = null or Table.IsEmpty(Weekly) then null else List.Max(Weekly[__Week]),
            VivaKept = Table.SelectRows(Viva, each [MetricDate] = null or [MetricDate] < Cutover or [MetricDate] > LastWeek),
            Text0 = (v as any) as text => if v = null then "" else Text.From(v),
            Keyed = Table.AddColumn(Table.SelectRows(Viva, each [PersonId] <> null), "__Key", each
                (if [MetricDate] = null then "" else Date.ToText([MetricDate], [Format="yyyy-MM-dd", Culture="en-US"]))
                & "|" & Text0(Record.FieldOrDefault(_, "SpendingPolicyId", null))
                & "|" & Text0(Record.FieldOrDefault(_, "ServiceId", null)), type text),
            Latest = Table.Buffer(Table.Group(Keyed, {"PersonId"}, {
                {"__Row", each Record.RemoveFields(Table.Max(_, "__Key"), "__Key"), type record}})),
            Index = (field as text) as record =>
                let
                    Matched = Table.SelectRows(Table.AddColumn(Latest, "__Match",
                        each Fold(Record.FieldOrDefault([__Row], field, null)), type text), each [__Match] <> null),
                    Grouped = Table.Group(Matched, {"__Match"}, {{"__Row", each Table.Max(_, "PersonId")[__Row], type record}})
                in
                    if Table.IsEmpty(Grouped) then [] else Record.FromList(Grouped[__Row], Grouped[__Match]),
            ByEntra = Index("EntraId"),
            ByUpn = Index("UserPrincipalName"),
            ByPerson = Index("PersonId"),
            Lookup = (index as record, key as nullable text) as nullable record =>
                if key = null then null else Record.FieldOrDefault(index, key, null),
            Blank = Record.FromList(List.Repeat({null}, List.Count(Columns)), Columns),
            Label = (id as any) as text =>
                let
                    Folded = Fold(id),
                    Compact = if Folded = null then null else Text.Remove(Folded, {" ", "-", "_", "."}),
                    Spaced = if Folded = null then "" else Text.Replace(Text.Replace(Text.Trim(Text.From(id)), "_", " "), "-", " "),
                    Words = Splitter.SplitTextByCharacterTransition({"a".."z"}, {"A".."Z"})(Spaced),
                    Joined = Text.Combine(List.Select(List.Transform(Words, Text.Trim), each _ <> ""), " ")
                in
                    if Compact = null then "Other"
                    else if Compact = "cowork" then "Cowork"
                    else if Compact = "workiq" then "Work IQ API"
                    else if Compact = "unattributed" then "Unattributed"
                    else Text.Upper(Text.Start(Joined, 1)) & Text.Middle(Joined, 1),
            Records = if LastWeek = null then {} else List.Buffer(List.Transform(Table.ToRecords(Weekly), (w) =>
                let
                    Match = List.First(List.RemoveNulls({
                        Lookup(ByEntra, w[__User]), Lookup(ByUpn, Fold(w[Upn])),
                        Lookup(ByPerson, w[__User]), Lookup(ByPerson, Fold(w[Upn]))}), null),
                    Base = if Match = null then Blank else Record.SelectFields(Match, Columns, MissingField.UseNull),
                    VivaUpn = Record.FieldOrDefault(Base, "UserPrincipalName", null),
                    VivaEntra = Record.FieldOrDefault(Base, "EntraId", null),
                    Values = Base & [
                        PersonId = if Match = null then w[__User] else Match[PersonId],
                        UserPrincipalName = if Fold(VivaUpn) <> null then VivaUpn else w[Upn],
                        EntraId = if Fold(VivaEntra) <> null then VivaEntra else w[__User],
                        ServiceId = w[ServiceId],
                        ServiceName = Label(w[ServiceId]),
                        MetricDate = w[__Week],
                        SessionCount = w[SessionCount],
                        CreditsUsed = w[CreditsUsed]
                    ]
                in
                    Record.SelectFields(Values, Columns, MissingField.UseNull))),
            ApiTable = Value.ReplaceType(Table.FromRecords(Records, Columns, MissingField.UseNull), Value.Type(Viva)),
            Result = if LastWeek = null then Viva else Table.Combine({VivaKept, ApiTable})
        in
            Result,
    ServiceNameLabelled = Table.TransformColumns(
        __VivaCreditMetricsApiFirst,"""


def transform(text, where):
    """Return the API-first text, refusing anything but the known pre-union or final form."""
    if MARKER in text:
        original = text.replace(STEP, ANCHOR)
        require(MARKER not in original and transform(original, where) == text,
                f"{where}: the API-first step has changed; review before patching")
        return text
    require(text.count(ANCHOR) == 1, f"{where}: expected one ServiceNameLabelled anchor")
    return text.replace(ANCHOR, STEP)


def patched(value, where):
    lines = isinstance(value, list)
    text = "\n".join(value) if lines else value
    result = transform(text, where)
    return result.split("\n") if lines else result


def build(raw, where="template"):
    package = Package(raw)
    schema, encode_schema = layout_for(package.contents["DataModelSchema"], "DataModelSchema")
    unapplied, encode_pending = layout_for(package.contents["UnappliedChanges"], "UnappliedChanges")
    before_schema, before_pending = copy.deepcopy(schema), copy.deepcopy(unapplied)
    expressions = [e for e in schema["model"]["expressions"] if e["name"] == NAME]
    queries = [q for q in unapplied["queries"] if q["name"] == NAME]
    require(len(expressions) == 1 and len(queries) == 1, f"{where}: expected one {NAME} in each part")
    for query in unapplied["queries"]:
        cache = query.get("lastLoadedAsTableFormulaText") or ""
        require("__VivaCreditMetricsUnlabelled" not in cache, f"{where}: cached {NAME} text in {query['name']}")
    expression, pending = expressions[0], queries[0]
    expression["expression"] = patched(expression["expression"], where + " DataModelSchema")
    pending["text"] = patched(pending["text"], where + " UnappliedChanges")
    require(expression["expression"] == pending["text"], f"{where}: {NAME} differs between parts")
    if schema == before_schema and unapplied == before_pending:
        return raw, []
    for document, original, path in ((schema, before_schema, ("model", "expressions", "expression")),
                                      (unapplied, before_pending, ("queries", "text"))):
        masked = []
        for item in (document, original):
            item = copy.deepcopy(item)
            items = item["model"]["expressions"] if path[0] == "model" else item["queries"]
            for entry in items:
                if entry["name"] == NAME:
                    entry[path[-1]] = None
            masked.append(item)
        require(masked[0] == masked[1], f"{where}: unexpected change outside {NAME}")
    updates = {"DataModelSchema": encode_schema(schema), "UnappliedChanges": encode_pending(unapplied)}
    candidate = package.rebuild(updates)
    check = Package(candidate)
    for part in package.contents:
        if part not in updates:
            require(check.contents[part] == package.contents[part], f"{where}: unrelated part changed: {part}")
    return candidate, [NAME]


def source(path):
    data = path.read_bytes()
    require(not data.startswith(b"\xef\xbb\xbf"), f"{path.name}: unexpected BOM")
    text = data.decode("utf-8")
    require("\r" not in text and not text.endswith("\n"), f"{path.name}: expected LF without a final newline")
    return data, transform(text, str(path.relative_to(HERE))).encode("utf-8")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    templates = []
    for path in TEMPLATES:
        raw = path.read_bytes()
        candidate, changes = build(raw, path.parent.name)
        templates.append((path, raw, candidate, changes))
    sources = [(path, *source(path)) for path in SOURCES]
    pending = False
    for path, raw, candidate, changes in templates:
        print(f"{path.parent.name}: {'needs API-first credits' if changes else 'ok'}")
        pending = pending or bool(changes)
        if changes and not (args.check or args.dry_run):
            publish(path, raw, candidate)
    for path, before, after in sources:
        print(f"{path.relative_to(HERE)}: {'needs API-first credits' if before != after else 'ok'}")
        pending = pending or before != after
        if before != after and not (args.check or args.dry_run):
            path.write_bytes(after)
    return int(args.check and pending)


if __name__ == "__main__":
    sys.exit(main())
