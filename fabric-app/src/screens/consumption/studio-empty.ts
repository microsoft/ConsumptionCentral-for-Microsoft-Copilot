//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

export const PPAC_URL = "https://admin.powerplatform.microsoft.com/";
export const PPAC_EXPORT_TITLE = "Needs a Power Platform admin center export";
/** Where the installer asks for credit exports in a Fabric install. */
export const UPLOAD_FOLDER = "Files/analytics_hub_uploads";

export interface EmptyText {
    title: string;
    description: string;
}

/**
 * The KPI row's empty state. The totals read the tenant daily table, so an
 * empty row with credits in the user snapshot means the totals weren't built,
 * not that nobody used an agent.
 */
export function studioTotalsEmpty(userCredits: boolean): EmptyText {
    return userCredits
        ? {
              title: "Copilot Studio totals aren't loaded yet",
              description:
                  "The user snapshot has Copilot Studio credits, but no dated tenant totals matched this period. User reports and tenant billing have different coverage. Check the detailed Studio consumption load and refresh the semantic model; do not substitute the tenant entitlement snapshot for daily usage.",
          }
        : {
              title: "No Copilot Studio consumption loaded",
              description:
                  "No dated Studio consumption rows are available for this period. This is not evidence of zero usage. Check that a supported detailed API report or PPAC export has loaded.",
          };
}

/** The daily chart's empty state, on the same terms as the KPI row's. */
export function studioDailyEmpty(userCredits: boolean): EmptyText {
    return userCredits
        ? {
              title: "No daily totals yet",
              description:
                  "The user snapshot has Copilot Studio credits, but the tenant totals have no days in this period. Check the dated consumption source and refresh the model. Cumulative tenant entitlement balances cannot be plotted as daily usage.",
          }
        : {
              title: "No daily consumption loaded",
              description: "No dated tenant consumption rows are available in this period; usage is unknown, not zero.",
          };
}
