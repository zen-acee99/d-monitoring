# DICT Region V Monitoring & Operations System
## Official Comprehensive User Manual & Operations Guide

---

## 1. System Overview & Architecture

The **DICT Region V Monitoring and Operations System** is an enterprise-grade digital platform engineered for the **Department of Information and Communications Technology (DICT) Regional Office No. V (Bicol Region)**. It delivers real-time operational monitoring, geographic telemetry, infrastructure deployment tracking, and centralized administration across all six Bicol provinces:
*   **Albay**
*   **Camarines Norte**
*   **Camarines Sur**
*   **Catanduanes**
*   **Masbate**
*   **Sorsogon**

The system centralizes operational data for regional leadership, provincial officers, and technical focals to track program lifecycles, milestone completions, budget allocations, and field activity schedules.

### Core Architecture Highlights

```mermaid
flowchart TD
    subgraph UI_Layer["Frontend Presentation Layer"]
        A["Executive Dashboard & Regional Heatmap"]
        B["Provincial Project Monitoring (FW4A, GovNet, GECS, DTC)"]
        C["Project Detail & Live Analytics"]
        D["Regional Activity Calendar"]
        E["Project Configuration & Data Manager"]
        F["User Directory & Access Management"]
        G["User Profile & System Preferences"]
    end

    subgraph Security["Security & Access Boundary"]
        H["ModuleGuard (RBAC)"]
        I["Google DICT Workspace SSO Authentication"]
        J["Provincial Data Scoping Engine"]
    end

    subgraph Engine["Processing & Analytics Engines"]
        K["Universal KPI & Metrics Aggregator"]
        L["Geographic Heatmap & Telemetry Engine"]
        M["Universal Report Generator (CSV / XLSX / PDF)"]
        N["Regional Calendar Event Scheduler"]
    end

    subgraph Data_Layer["Storage & External Infrastructure"]
        O[("Turso Cloud SQLite DB")]
        P["Cloudflare R2 / S3 Object Storage"]
        Q["Client Local Storage Cache"]
    end

    UI_Layer --> Security
    Security --> Engine
    Engine --> Data_Layer
```

---

## 2. User Authentication & Role-Based Access Control (RBAC)

![System Login Portal](/C:/Users/Ace/.gemini/antigravity/brain/1b01b64c-6b31-4d10-a765-fcb7ef57f509/manual_screenshots/login_portal.png)

### 2.1 Logging In
1. Navigate to the official system portal URL (e.g., `https://r5-monitoring.vercel.app` or your local deployment `http://localhost:3000`).
2. Unauthenticated sessions are automatically routed to the **Authentication Gateway**.
3. Click **"Sign in with Google"** and authenticate using your authorized `@dict.gov.ph` or approved Google account.
4. Upon successful identity verification, the application initializes your session token, verifies role permissions via `ModuleGuard`, and opens the **Executive Overview Dashboard**.

### 2.2 System Roles & Permissions Hierarchy

| Role | Operational Scope & Privileges |
|---|---|
| **Super Admin** | Unrestricted access across all regional modules, system configuration, user role management, and database telemetry. |
| **Regional Director / ARD** | Read-write oversight across all 6 Bicol provinces, universal analytics, high-level reporting, and regional calendar events. |
| **Division Chief (TOD / AFMS)** | Operations oversight for Technical Operations and Administrative/Finance divisions, program milestones, and provincial metrics. |
| **Provincial Officer (PO)** | Dedicated operational management for assigned province (*Albay, Camarines Norte, Camarines Sur, Catanduanes, Masbate, or Sorsogon*). |
| **Project Focal / Technical Personnel** | Telemetry data input, project milestone updates, site inspection logging, and activity scheduling. |
| **Observer / Stakeholder** | Read-only access to executive dashboard summaries and public program rollouts. |

---

## 3. Executive Dashboard & Regional Overview

![Executive Dashboard Overview](/C:/Users/Ace/.gemini/antigravity/brain/1b01b64c-6b31-4d10-a765-fcb7ef57f509/manual_screenshots/dashboard_overview.png)

The Executive Dashboard provides leadership and operations personnel with consolidated, real-time situational awareness across all ICT initiatives in the Bicol Region.

### 3.1 Key Performance Indicators (KPIs)
*   **Total Active Projects**: Cumulative number of monitored DICT initiatives across the region.
*   **Operational Free Wi-Fi Sites**: Real-time count of live public Wi-Fi access points deployed across plazas, rural health units (RHUs), transport terminals, and educational facilities.
*   **Network Bandwidth Throughput**: Consolidated regional bandwidth telemetry and link health monitoring.
*   **Regional Beneficiaries**: Cumulative count of citizens, government agencies, and students benefiting from regional ICT services.
*   **Overall Deployment Progress**: Weighted percentage gauge measuring regional project milestones against annual targets.

### 3.2 Bicol Regional Geographic Heatmap & Telemetry

![Bicol Map and Telemetry](/C:/Users/Ace/.gemini/antigravity/brain/1b01b64c-6b31-4d10-a765-fcb7ef57f509/manual_screenshots/bicol_map_telemetry.png)

The interactive SVG geographic map visualizes provincial distribution and deployment density:
*   **Interactive Province Filtering**: Click on any province (*Albay, Camarines Norte, Camarines Sur, Catanduanes, Masbate, Sorsogon*) to filter the dashboard metrics to that specific territory.
*   **Live Status Color Codes**:
    *   **Green (Operational)**: All provincial links and targets are on schedule and active.
    *   **Amber (Under Maintenance / Degraded)**: Sites undergoing maintenance or scheduled inspections.
    *   **Red (Critical / Offline)**: Operational bottlenecks, outages, or delayed milestones requiring regional attention.
*   **Provincial Quick Stats Hover**: Hovering over any provincial node reveals active site counts, project focal contacts, and completion ratios.

### 3.3 Universal Report Generator
1. Click the **"Export Report"** button located at the upper-right corner of the Dashboard.
2. Select the report scope:
   *   `Regional Consolidated`: Complete roll-up of all 6 provinces.
   *   `Provincial Specific`: Filtered to a single provincial office.
3. Choose the export format (**PDF Summary** or **Excel / CSV Dataset**).
4. Click **"Download Report"** to generate an official formatted document with DICT Region V letterhead and timestamps.

---

## 4. DICT Major Project Monitoring & Provincial Analytics

![Project Analytics & Deployment Monitoring](/C:/Users/Ace/.gemini/antigravity/brain/1b01b64c-6b31-4d10-a765-fcb7ef57f509/manual_screenshots/project_analytics.png)

The Project Monitoring module tracks performance, budget burn rates, equipment inventory, and milestone schedules across flagship DICT programs.

### 4.1 Flagship Programs Monitored
*   **Free Wi-Fi for All (FW4A)**: Public broadband deployment across provincial public spaces, rural health units, public schools, and transport terminals.
*   **Government Emergency Communications System (GECS)**: Disaster emergency telecommunications vehicles (MOVE), satellite terminals, and emergency radio networks stationed throughout Region V.
*   **National Broadband Program (NBP) & GovNet**: Fiber optic backbone links, GovNet rings connecting regional government centers (Legazpi City and Naga City), and dark fiber interconnects.
*   **Digital Transformation Centers (DTC) / Tech4ED**: Community ICT resource centers established in geographically isolated and disadvantaged areas (GIDA).
*   **eGovPH & eLGU Ecosystem**: Provincial and municipal LGU onboarding for digital citizen services, electronic permits, and unified regional portals.
*   **ICT Literacy and Competency Development (ILCDB)**: Technical training programs, certifications, and skills empowerment webinars.
*   **Cybersecurity & CERT**: Regional cyber threat monitoring, vulnerability advisories, and emergency response teams.

### 4.2 Provincial Analytics & Milestones
Each program view provides:
*   **Target vs. Actual Deployment Gauges**: Bar and radial charts visualizing targeted vs. deployed assets.
*   **Provincial Distribution Matrices**: Side-by-side comparative breakdowns across Albay, Camarines Norte, Camarines Sur, Catanduanes, Masbate, and Sorsogon.
*   **Site Masterlist & Telemetry Table**: Searchable, paginated registry with site name, coordinates, supplier, bandwidth allocation, and live operational status.
*   **Milestone Timeline**: Progress indicators from initial survey to installation, commissioning, and final inspection.

---

## 5. Regional Operations & Activity Calendar

![Regional Calendar View](/C:/Users/Ace/.gemini/antigravity/brain/1b01b64c-6b31-4d10-a765-fcb7ef57f509/manual_screenshots/regional_calendar.png)

The Regional Calendar (`/calendar`) provides a synchronized operational scheduling hub for field inspections, project rollouts, coordination meetings, stakeholder orientations, and non-working statutory holidays.

### 5.1 Calendar Views & Navigation
*   **Month Grid View**: Standard monthly calendar layout with color-coded event pills.
*   **Agenda View**: Linear, chronological list of upcoming regional and provincial activities.
*   **Provincial Office Filter**: View only activities scheduled within a specific province or regional division.
*   **Program Filter**: Filter events by specific program (*Free Wi-Fi, GECS, ILCDB, GovNet, Administration*).

### 5.2 Scheduling a Regional Event
1. Click **"+ Add Event"** or double-click any calendar date cell.
2. Complete the event modal fields:
   *   **Event Title**: Descriptive name (e.g., *Sorsogon FW4A Site Validation*).
   *   **Target Province & Venue**: Select provincial station and venue address.
   *   **Program Category**: Select associated DICT program.
   *   **Start & End Timestamps**: Single-day or multi-day span.
   *   **Focal Person**: Assigned technical officer.
   *   **Description & Objectives**: Scope of deployment and expected deliverables.
3. Click **"Save Event"** to broadcast to the regional operations calendar.

---

## 6. Project Data Management & System Administration

Administrators and Provincial Focals manage operational baselines, master site data, and personnel access under **Settings**.

### 6.1 Project Configuration (`/settings/projects`)
*   **Create / Edit Projects**: Register new regional ICT initiatives with target milestones and budget allocations.
*   **Provincial Target Setting**: Adjust annual target site counts and deliverables for each provincial station.
*   **Site Masterlist Import**: Bulk upload site inventories via structured CSV or Excel templates with automated schema validation.
*   **Status Override**: Temporarily update site statuses during scheduled maintenance windows or severe weather advisories.

### 6.2 User Directory & Access Management (`/settings/users`)
*   **User Onboarding**: Register new personnel with their official `@dict.gov.ph` email, designation, and contact number.
*   **Provincial Station Assignment**: Bind users to their respective provincial operational boundaries.
*   **Module Permissions (RBAC)**: Manage granular feature access switches (*Executive Overview, Project Analytics, Calendar, Data Config, Admin*) enforcing the principle of least privilege.
*   **Account Deactivation / Revocation**: Instantly revoke system access when personnel transition or complete contracts.

---

## 7. User Profile & System Preferences

![User Profile & System Settings](/C:/Users/Ace/.gemini/antigravity/brain/1b01b64c-6b31-4d10-a765-fcb7ef57f509/manual_screenshots/user_profile_p12_keystore.png)

The Profile module (`/settings/profile`) allows users to review their credentials, operational station, and display preferences.

### 7.1 Profile Information
*   **Full Name & Designation**: Official DICT position (e.g., *Project Development Officer II*, *Information Technology Officer I*).
*   **Assigned Station / Division**: Provincial Office or Regional Technical Operations Division.
*   **Official Email**: Secure Google Workspace authenticated identity.

### 7.2 System & Display Preferences
*   **Dark Mode Visual Theme**: High-contrast, eye-friendly dark palette optimized for operations center video walls and control rooms.
*   **Seasonal Effects Toggle**: Enable or disable holiday ambient visual effects (e.g., snowfall toggle) via personal preference without affecting operational screens.
*   **Cache Management**: Clear localized browser storage cache to immediately pull latest project schema updates.

---

## 8. Troubleshooting & Frequently Asked Questions (FAQ)

### Q1: How do I filter project statistics and site lists for a specific province?
> [!NOTE]
> On the **Executive Dashboard**, simply click directly on any province on the interactive **Bicol Geographic Map** (*Albay, Camarines Norte, Camarines Sur, Catanduanes, Masbate, or Sorsogon*). The KPI summary cards, active site counters, and project table will immediately update to reflect only data from that selected province. To reset back to the full region, click the **"Reset Filter"** or **"Regional Consolidated"** button.

### Q2: Why does a project show "Pending Sync" or discrepancies with field counts?
> [!NOTE]
> Discrepancies usually occur when field inspection reports are awaiting validation by the Provincial Officer. Provincial Focals must submit site completion reports through **Project Data Configuration** (`/settings/projects`). Once approved, regional aggregates sync within 60 seconds.

### Q3: Can I export regional analytics into Excel or PDF for executive reporting?
> [!NOTE]
> **Yes.** On both the **Executive Dashboard** and **Project Monitoring** pages, click the **"Export Report"** button located at the top-right toolbar. Select **Excel (XLSX)** for detailed tabular datasets with raw figures, or **PDF Document** for an executive summary complete with DICT Region V letterhead, charts, and date stamps.

### Q4: How do I schedule a provincial field deployment on the Regional Calendar?
> [!NOTE]
> 1. Open **Regional Calendar** (`/calendar`).
> 2. Click the **"+ Add Event"** button or click directly on the scheduled calendar date.
> 3. Fill in the deployment details, select the target province, and assign the lead focal officer.
> 4. Click **"Save Event"**. The activity will now appear on all regional users' calendar feeds and provincial filters.

### Q5: What user permissions are needed to modify project configuration under `/settings/projects`?
> [!NOTE]
> Access to `/settings/projects` requires either **Super Admin**, **Division Chief**, or an authorized **Provincial Officer** account. Standard technical staff and observers have read-only privileges. To request configuration access, contact the Regional System Administrator via the User Access module.

---

## 9. Quick Reference & System Support Directory

| Action / Workflow | Navigation Shortcut / Path |
|---|---|
| Return to Regional Dashboard | Click **DICT Logo** in top header or `Overview` in navigation sidebar |
| Provincial Node Filter | Click any province on the **Bicol Regional Heatmap** |
| Project Analytics & Sites | Navigate to `Projects` $\rightarrow$ Select specific program (FW4A, GECS, etc.) |
| Regional Operational Calendar | Click `Calendar` in sidebar (`/calendar`) |
| Export Regional Reports | Click **"Export Report"** button on Dashboard or Project pages |
| Project Data Configuration | Navigate to `Settings` $\rightarrow$ `Project Config` (`/settings/projects`) |
| User Directory & Access | Navigate to `Settings` $\rightarrow$ `User Access` (`/settings/users`) |
| My Profile & Preferences | Click User Avatar in top right $\rightarrow$ Select **"My Profile"** (`/settings/profile`) |

---

### Official Regional Office Support

**Department of Information and Communications Technology (DICT)**  
**Regional Office No. V (Bicol Region)**  
*2nd Floor, Embarcadero de Legazpi Building, Legazpi Boulevard, Legazpi Port Area, Legazpi City 4500*  
*Official Regional Helpdesk: `region5@dict.gov.ph`*  
*Technical Operations Division: `region5.tod@dict.gov.ph`*  
