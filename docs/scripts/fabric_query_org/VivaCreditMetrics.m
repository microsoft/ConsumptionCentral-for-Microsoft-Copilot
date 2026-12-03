let
    // Some exports leave ServiceName empty for a service the tenant has not
    // named yet. Left blank it surfaces as an empty entry in the Cowork /
    // Work IQ slicer, so label it rather than dropping the rows - they still
    // carry real credits.
    __VivaCreditMetricsUnlabelled = (
        let
            Tbl = GetTable("viva_credits_weekly"),
            Empty = #table(type table [
                PersonId = text, UserPrincipalName = text, PeopleHistoricalId = text, EntraId = text,
                ServiceId = text, ServiceName = text, SpendingPolicyId = text, MetricDate = date,
                SessionCount = Int64.Type, SpendingPolicyLimit = Int64.Type, CreditsUsed = number,
                UserLimit = Int64.Type, PolicyName = text, IncludedServices = text
            ], {}),
            Key = (n as text) as text => Text.Lower(Text.Remove(n, {" ", "_", "-"})),
            Find = (cols as list, aliases as list) as nullable text =>
                List.First(List.Select(cols, each List.Contains(aliases, Key(_))), null),
            Identity = (v as any) as nullable text =>
                if v = null then null else let t = Text.Lower(Text.Trim(Text.From(v))) in if t = "" then null else t,
            Result =
                if Tbl = null then Empty
                else
                    let
                        Cols = Table.ColumnNames(Tbl),
                        UpnCol = Find(Cols, {"userprincipalname", "upn", "userprincipal", "email", "mail"}),
                        PidCol = Find(Cols, {"personid", "personidnormalized", "personidnormalised"}),
                        PhidCol = Find(Cols, {"peoplehistoricalid", "personhistoricalid", "phid"}),
                        EntraCol = Find(Cols, {"entraid", "entraobjectid", "objectid", "aadobjectid", "aadid", "aad"}),
                        WithUpn = if UpnCol = null then Table.AddColumn(Tbl, "UserPrincipalName", each null, type text)
                            else if UpnCol = "UserPrincipalName" then Tbl
                            else Table.RenameColumns(Tbl, {{UpnCol, "UserPrincipalName"}}),
                        WithPid = if PidCol = null then Table.AddColumn(WithUpn, "PersonId",
                                each Identity(Record.Field(_, "UserPrincipalName")), type text)
                            else if PidCol = "PersonId" then WithUpn
                            else Table.RenameColumns(WithUpn, {{PidCol, "PersonId"}}),
                        WithPhid = if PhidCol = null then Table.AddColumn(WithPid, "PeopleHistoricalId", each null, type text)
                            else if PhidCol = "PeopleHistoricalId" then WithPid
                            else Table.RenameColumns(WithPid, {{PhidCol, "PeopleHistoricalId"}}),
                        WithEntra = if EntraCol = null then Table.AddColumn(WithPhid, "EntraId", each null, type text)
                            else if EntraCol = "EntraId" then WithPhid
                            else Table.RenameColumns(WithPhid, {{EntraCol, "EntraId"}}),
                        Cleaned = Table.TransformColumns(WithEntra, {
                            {"PersonId", Identity, type nullable text},
                            {"UserPrincipalName", Identity, type nullable text},
                            {"PeopleHistoricalId", Identity, type nullable text},
                            {"EntraId", Identity, type nullable text}
                        }),
                        WithResolvedPid = Table.AddColumn(Cleaned, "__ResolvedPersonId",
                            each if [PersonId] <> null and [PersonId] <> "" then [PersonId] else [UserPrincipalName],
                            type nullable text),
                        Normalised = Table.RenameColumns(
                            Table.RemoveColumns(WithResolvedPid, {"PersonId"}), {{"__ResolvedPersonId", "PersonId"}}),
                        Renamed = List.Accumulate({
                            {"SessionCount", {"sessioncount", "sessions"}},
                            {"SpendingPolicyLimit", {"spendingpolicylimit", "policylimit"}},
                            {"CreditsUsed", {"creditsused", "totalcopilotcreditsused", "totalcopilotcredits", "totalcreditsused", "totalcredits"}},
                            {"UserLimit", {"userlimit"}},
                            {"ServiceId", {"serviceid"}},
                            {"ServiceName", {"servicename"}},
                            {"SpendingPolicyId", {"spendingpolicyid", "policyid"}},
                            {"MetricDate", {"metricdate", "weekstart", "weekstartdate"}},
                            {"PolicyName", {"policyname"}},
                            {"IncludedServices", {"includedservices"}}
                        }, Normalised, (tbl, spec) =>
                            // Header spellings drift: the ingestion notebook writes snake_case, while a raw
                            // Viva/ValueLens export keeps display names such as "Total Copilot Credits used".
                            // Match on the normalised key so every spelling binds instead of silently
                            // arriving as an all-null column via MissingField.UseNull below.
                            let
                                Target = spec{0},
                                Cols = Table.ColumnNames(tbl),
                                Source = Find(Cols, spec{1})
                            in
                                if Source = null or Source = Target or List.Contains(Cols, Target)
                                then tbl
                                else Table.RenameColumns(tbl, {{Source, Target}})),
                        Kept = Table.SelectColumns(Renamed, List.Union({
                            {
                                "PersonId","UserPrincipalName","PeopleHistoricalId","EntraId",
                                "ServiceId","ServiceName","SpendingPolicyId","MetricDate",
                                "SessionCount","SpendingPolicyLimit","CreditsUsed","UserLimit",
                                "PolicyName","IncludedServices"
                            },
                            Table.ColumnNames(Renamed)
                        }), MissingField.UseNull),
                        Typed = Table.TransformColumnTypes(Kept, {
                            {"PersonId", type text}, {"UserPrincipalName", type text},
                            {"PeopleHistoricalId", type text}, {"EntraId", type text},
                            {"ServiceId", type text}, {"ServiceName", type text},
                            {"SpendingPolicyId", type text}, {"MetricDate", type date},
                            {"SessionCount", Int64.Type}, {"SpendingPolicyLimit", Int64.Type},
                            {"CreditsUsed", type number}, {"UserLimit", Int64.Type},
                            {"PolicyName", type text}, {"IncludedServices", type text}
                        })
                    in
                        Typed
        in
            Result
    ),
    // API first: completed Graph Cost Management weeks (Sunday to Saturday, UTC) replace the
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
        __VivaCreditMetricsApiFirst,
        {{"ServiceName", each if _ = null or Text.Trim(Text.From(_)) = "" then "Other" else _, type text}}
    )
in
    ServiceNameLabelled