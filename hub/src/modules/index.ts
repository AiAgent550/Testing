// Module registry: the only place that lists every module.
import type { Module } from "./types";
import auth from "./auth";
import system from "./system";
import customers from "./customers";
import vehicles from "./vehicles";
import bookings from "./bookings";
import jobs from "./jobs";
import ai from "./ai";
import leads from "./leads";
import social from "./social";
import notifications from "./notifications";
import invoices from "./invoices";
import mail from "./mail";
import calendar from "./calendar";
import parts from "./parts";
import workshop from "./workshop";
import reports from "./reports";
import cash from "./cash";

export const modules: Module[] = [auth, system, customers, vehicles, bookings, jobs, ai, leads, social, notifications, invoices, mail, calendar, parts, workshop, reports, cash];
