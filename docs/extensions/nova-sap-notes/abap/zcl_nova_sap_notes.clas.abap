"! Nova SAP-note service: logic (ADR-0012 of the ARC-1 fork).
"! DOCUMENTATION SAMPLE — ARC-1 never installs, creates or deletes this class. Basis installs it
"! manually, in the local package $ZNOVA of the DEVELOPMENT system only, after the live checks in
"! docs_page/nova-sap-notes.md. Every line marked "VERIFY LIVE" depends on SAP objects whose exact
"! interface this repository has not verified on a real system.
"!
"! What it does: schedules SAP's note-download report, one background job per note, and reads the
"! state and text of downloaded notes. It never implements, deimplements, resets or deletes a note,
"! and it runs no other report, job, class or function module on request.
CLASS zcl_nova_sap_notes DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    TYPES ty_note TYPE c LENGTH 10.
    TYPES ty_notes TYPE STANDARD TABLE OF ty_note WITH EMPTY KEY.

    TYPES: BEGIN OF ty_job,
             job_name   TYPE btcjob,
             job_count  TYPE btcjobcnt,
             status     TYPE btcstatus,
             started_at TYPE string,
           END OF ty_job,
           ty_jobs TYPE STANDARD TABLE OF ty_job WITH EMPTY KEY.

    TYPES: BEGIN OF ty_download_result,
             note      TYPE ty_note,
             outcome   TYPE string,
             job_name  TYPE btcjob,
             job_count TYPE btcjobcnt,
             message   TYPE string,
           END OF ty_download_result,
           ty_download_results TYPE STANDARD TABLE OF ty_download_result WITH EMPTY KEY.

    TYPES: BEGIN OF ty_status,
             note                       TYPE ty_note,
             downloaded                 TYPE abap_bool,
             version                    TYPE string,
             language                   TYPE string,
             title                      TYPE string,
             processing_status          TYPE string,
             processing_status_text     TYPE string,
             implementation_status      TYPE string,
             validity_ranges            TYPE i,
             correction_objects         TYPE i,
             jobs                       TYPE ty_jobs,
           END OF ty_status,
           ty_statuses TYPE STANDARD TABLE OF ty_status WITH EMPTY KEY.

    TYPES: BEGIN OF ty_text,
             note     TYPE ty_note,
             version  TYPE string,
             language TYPE string,
             title    TYPE string,
             format   TYPE string,
             text     TYPE string,
           END OF ty_text.

    CONSTANTS c_max_notes TYPE i VALUE 20.
    CONSTANTS c_local_package TYPE devclass VALUE '$ZNOVA'.
    CONSTANTS c_handler_class TYPE sobj_name VALUE 'ZCL_NOVA_SAP_NOTES_HTTP'.
    "! SAP's note-download report named by the product owner. VERIFY LIVE: exists in TRDIR.
    CONSTANTS c_download_report TYPE progname VALUE 'SCWN_NOTE_DOWNLOAD'.
    "! Selection-screen parameter that takes the note number. VERIFY LIVE in SE38 before activation:
    "! the service refuses to schedule while this placeholder is unchanged.
    CONSTANTS c_note_parameter TYPE rsscr_name VALUE 'VERIFY_ME'.
    CONSTANTS c_job_prefix TYPE c LENGTH 11 VALUE 'ZNOVA_NOTE_'.
    "! Client roles (T000-CCCATEGORY) where the service may run: C = customizing/development.
    CONSTANTS c_allowed_client_roles TYPE string VALUE 'C'.

    "! Strict request parser: exactly {"notes":["<10 digits>",...]} (whitespace ignored), 1..20 notes.
    "! An empty result means the request is refused.
    CLASS-METHODS parse_download_request
      IMPORTING iv_body         TYPE string
      RETURNING VALUE(rt_notes) TYPE ty_notes.

    "! Parses the query value "0002267308,0000000012"; empty table = refused.
    CLASS-METHODS parse_note_list
      IMPORTING iv_list         TYPE string
      RETURNING VALUE(rt_notes) TYPE ty_notes.

    "! Package of the handler class as recorded in TADIR (filled by check_environment).
    DATA mv_service_package TYPE devclass READ-ONLY.

    "! Returns an empty string when the service may run here, else the refusal reason.
    METHODS check_environment RETURNING VALUE(rv_reason) TYPE string.

    METHODS schedule_downloads
      IMPORTING it_notes          TYPE ty_notes
      RETURNING VALUE(rt_results) TYPE ty_download_results.

    METHODS read_status
      IMPORTING it_notes           TYPE ty_notes
      RETURNING VALUE(rt_statuses) TYPE ty_statuses.

    METHODS read_text
      IMPORTING iv_note        TYPE ty_note
      RETURNING VALUE(rs_text) TYPE ty_text.

  PRIVATE SECTION.
    METHODS schedule_one
      IMPORTING iv_note          TYPE ty_note
      RETURNING VALUE(rs_result) TYPE ty_download_result.
    METHODS delete_job
      IMPORTING iv_job_name  TYPE btcjob
                iv_job_count TYPE btcjobcnt.
    METHODS read_jobs
      IMPORTING iv_note        TYPE ty_note
      RETURNING VALUE(rt_jobs) TYPE ty_jobs.
ENDCLASS.


CLASS zcl_nova_sap_notes IMPLEMENTATION.

  METHOD parse_download_request.
    DATA(lv_body) = iv_body.
    REPLACE ALL OCCURRENCES OF REGEX `\s` IN lv_body WITH ``.
    " Anything but the exact shape (an extra key such as "implement") is refused.
    IF NOT matches( val = lv_body regex = `\{"notes":\[("[0-9]{10}",){0,19}"[0-9]{10}"\]\}` ).
      RETURN.
    ENDIF.
    FIND ALL OCCURRENCES OF REGEX `[0-9]{10}` IN lv_body RESULTS DATA(lt_matches).
    LOOP AT lt_matches INTO DATA(ls_match).
      DATA(lv_note) = CONV ty_note( lv_body+ls_match-offset(10) ).
      IF lv_note CO '0'.
        CLEAR rt_notes.
        RETURN.
      ENDIF.
      IF NOT line_exists( rt_notes[ table_line = lv_note ] ).
        APPEND lv_note TO rt_notes.
      ENDIF.
    ENDLOOP.
  ENDMETHOD.

  METHOD parse_note_list.
    IF NOT matches( val = iv_list regex = `([0-9]{10},){0,19}[0-9]{10}` ).
      RETURN.
    ENDIF.
    SPLIT iv_list AT ',' INTO TABLE DATA(lt_parts).
    LOOP AT lt_parts INTO DATA(lv_part).
      DATA(lv_note) = CONV ty_note( lv_part ).
      IF lv_note CO '0'.
        CLEAR rt_notes.
        RETURN.
      ENDIF.
      IF NOT line_exists( rt_notes[ table_line = lv_note ] ).
        APPEND lv_note TO rt_notes.
      ENDIF.
    ENDLOOP.
  ENDMETHOD.

  METHOD check_environment.
    " 1. Development/customizing client only.
    SELECT SINGLE cccategory FROM t000 INTO @DATA(lv_role) WHERE mandt = @sy-mandt.
    IF sy-subrc <> 0 OR lv_role IS INITIAL OR c_allowed_client_roles NS lv_role.
      rv_reason = |client { sy-mandt } is not a development client (role '{ lv_role }')|.
      RETURN.
    ENDIF.
    " 2. The service code itself must sit in the local, never-transported package.
    SELECT SINGLE devclass FROM tadir INTO @mv_service_package
      WHERE pgmid = 'R3TR' AND object = 'CLAS' AND obj_name = @c_handler_class.
    IF sy-subrc <> 0 OR mv_service_package <> c_local_package.
      rv_reason = |service class is not in the local package { c_local_package }|.
      RETURN.
    ENDIF.
    " 3. SAP authorization backstop: Open SQL SELECTs check no table authorization, so the caller must
    "    be allowed to use SNOTE. VERIFY LIVE: the right object/values for "download, not implement"
    "    on this release (S_TCODE SNOTE at least; S_CTS_ADMI/S_DEVELOP as SAP documents for SNOTE).
    AUTHORITY-CHECK OBJECT 'S_TCODE' ID 'TCD' FIELD 'SNOTE'.
    IF sy-subrc <> 0.
      rv_reason = `no authorization for transaction SNOTE`.
      RETURN.
    ENDIF.
  ENDMETHOD.

  METHOD schedule_downloads.
    LOOP AT it_notes INTO DATA(lv_note).
      APPEND schedule_one( lv_note ) TO rt_results.
    ENDLOOP.
  ENDMETHOD.

  METHOD schedule_one.
    rs_result-note = iv_note.
    IF c_note_parameter = 'VERIFY_ME'.
      rs_result-outcome = `refused`.
      rs_result-message = `service not configured: set the selection parameter of the download report`.
      RETURN.
    ENDIF.
    SELECT SINGLE name FROM trdir INTO @DATA(lv_report) WHERE name = @c_download_report.
    IF sy-subrc <> 0.
      rs_result-outcome = `refused`.
      rs_result-message = |report { c_download_report } not found|.
      RETURN.
    ENDIF.
    " One job per note; never a second one while the first is released, ready or running. Status 'P'
    " (scheduled, not released) is not counted here: a failed scheduling deletes its job below, and the
    " re-check after JOB_OPEN counts only recent 'P' jobs.
    DATA(lv_job_name) = CONV btcjob( |{ c_job_prefix }{ iv_note }| ).
    SELECT COUNT(*) FROM tbtco WHERE jobname = @lv_job_name AND status IN ('S','Y','Z','R').
    IF sy-dbcnt > 0.
      rs_result-outcome = `refused`.
      rs_result-message = `a download job for this note is already planned or running`.
      RETURN.
    ENDIF.

    DATA lv_job_count TYPE btcjobcnt.
    CALL FUNCTION 'JOB_OPEN'
      EXPORTING jobname  = lv_job_name
      IMPORTING jobcount = lv_job_count
      EXCEPTIONS OTHERS  = 1.
    IF sy-subrc <> 0.
      rs_result-outcome = `failed`.
      rs_result-message = `JOB_OPEN failed`.
      RETURN.
    ENDIF.
    " The check above and JOB_OPEN are not atomic: a concurrent call may have opened a job for the same
    " note meanwhile. Re-check now, also counting another call's unreleased job (status 'P') opened in
    " the last 10 minutes; if one exists, delete ours. Two racing calls may both back off, but never both
    " schedule. Older 'P' jobs are leftovers (dump or timeout before JOB_CLOSE) and must not block the
    " note forever. VERIFY LIVE: JOB_OPEN commits its TBTCO row (visible to other sessions) and
    " SDLDATE/SDLTIME hold the scheduling date and time in system time.
    DATA(lv_since_date) = sy-datum.
    DATA(lv_since_time) = CONV t( sy-uzeit - 600 ).
    IF sy-uzeit < '001000'.
      lv_since_date = sy-datum - 1.
    ENDIF.
    SELECT COUNT(*) FROM tbtco
      WHERE jobname = @lv_job_name AND jobcount <> @lv_job_count
        AND ( status IN ('S','Y','Z','R')
              OR ( status = 'P' AND ( sdldate > @lv_since_date
                                      OR ( sdldate = @lv_since_date AND sdltime >= @lv_since_time ) ) ) ).
    IF sy-dbcnt > 0.
      delete_job( iv_job_name = lv_job_name iv_job_count = lv_job_count ).
      rs_result-outcome = `refused`.
      rs_result-message = `another download job for this note was opened at the same time; retry in a few minutes`.
      RETURN.
    ENDIF.

    DATA lt_params TYPE STANDARD TABLE OF rsparams WITH EMPTY KEY.
    lt_params = VALUE #( ( selname = c_note_parameter kind = 'P' sign = 'I' option = 'EQ' low = iv_note ) ).
    SUBMIT (c_download_report) WITH SELECTION-TABLE lt_params
      VIA JOB lv_job_name NUMBER lv_job_count AND RETURN.
    IF sy-subrc <> 0.
      delete_job( iv_job_name = lv_job_name iv_job_count = lv_job_count ).
      rs_result-outcome = `failed`.
      rs_result-message = `SUBMIT VIA JOB failed`.
      RETURN.
    ENDIF.

    DATA lv_released TYPE btcchar1.
    CALL FUNCTION 'JOB_CLOSE'
      EXPORTING jobname          = lv_job_name
                jobcount         = lv_job_count
                strtimmed        = abap_true
      IMPORTING job_was_released = lv_released
      EXCEPTIONS OTHERS          = 1.
    DATA(lv_close_rc) = sy-subrc.
    IF lv_close_rc <> 0 OR lv_released IS INITIAL.
      " Without S_BTCH_JOB RELE the job is closed but never released: do not leave it behind.
      " lv_close_rc is kept because delete_job overwrites sy-subrc.
      delete_job( iv_job_name = lv_job_name iv_job_count = lv_job_count ).
      rs_result-outcome = `failed`.
      rs_result-message = COND #( WHEN lv_close_rc <> 0 THEN `JOB_CLOSE failed`
                                  ELSE `job not released (missing release authorization?)` ).
      RETURN.
    ENDIF.
    rs_result-outcome = `scheduled`.
    rs_result-job_name = lv_job_name.
    rs_result-job_count = lv_job_count.
  ENDMETHOD.

  METHOD delete_job.
    " VERIFY LIVE: BP_JOB_DELETE parameters on this release.
    CALL FUNCTION 'BP_JOB_DELETE'
      EXPORTING jobname    = iv_job_name
                jobcount   = iv_job_count
                forcedmode = abap_true
      EXCEPTIONS OTHERS    = 1.
    IF sy-subrc <> 0.
      " Nothing else to do: the first check ignores 'P' jobs and the re-check only counts recent ones,
      " so a leftover blocks retries for at most 10 minutes.
      RETURN.
    ENDIF.
  ENDMETHOD.

  METHOD read_jobs.
    DATA(lv_job_name) = CONV btcjob( |{ c_job_prefix }{ iv_note }| ).
    SELECT jobname, jobcount, status, strtdate, strttime FROM tbtco
      WHERE jobname = @lv_job_name
      ORDER BY sdldate DESCENDING, sdltime DESCENDING
      INTO TABLE @DATA(lt_jobs) UP TO 5 ROWS.
    LOOP AT lt_jobs INTO DATA(ls_job).
      APPEND VALUE #( job_name = ls_job-jobname job_count = ls_job-jobcount status = ls_job-status
                      started_at = |{ ls_job-strtdate }{ ls_job-strttime }| ) TO rt_jobs.
    ENDLOOP.
  ENDMETHOD.

  METHOD read_status.
    " VERIFY LIVE (SE11): the CWB* field names below (NUMM, VERSNO, LANGU, STEXT, PRSTATUS, NTSTATUS).
    " LANGU is the 1-character SAP language key, not ISO.
    LOOP AT it_notes INTO DATA(lv_note).
      DATA(ls_status) = VALUE ty_status( note = lv_note jobs = read_jobs( lv_note ) ).
      SELECT versno FROM cwbnthead WHERE numm = @lv_note
        ORDER BY versno DESCENDING INTO TABLE @DATA(lt_versions) UP TO 1 ROWS.
      IF lt_versions IS NOT INITIAL.
        ls_status-downloaded = abap_true.
        DATA(lv_versno) = lt_versions[ 1 ]-versno.
        ls_status-version = lv_versno.
        SELECT langu, stext FROM cwbntstxt WHERE numm = @lv_note AND versno = @lv_versno
          INTO TABLE @DATA(lt_titles) UP TO 1 ROWS.
        IF lt_titles IS NOT INITIAL.
          ls_status-language = lt_titles[ 1 ]-langu.
          ls_status-title = lt_titles[ 1 ]-stext.
        ENDIF.
        SELECT SINGLE prstatus, ntstatus FROM cwbntcust WHERE numm = @lv_note INTO @DATA(ls_cust).
        IF sy-subrc = 0.
          ls_status-processing_status = ls_cust-prstatus.
          ls_status-implementation_status = ls_cust-ntstatus.
          SELECT SINGLE text FROM cwbprstatt WHERE prstatus = @ls_cust-prstatus AND langu = @sy-langu
            INTO @ls_status-processing_status_text.
        ENDIF.
        SELECT COUNT(*) FROM cwbntvalid WHERE numm = @lv_note.
        ls_status-validity_ranges = sy-dbcnt.
        SELECT COUNT(*) FROM cwbciobj WHERE numm = @lv_note.
        ls_status-correction_objects = sy-dbcnt.
      ENDIF.
      APPEND ls_status TO rt_statuses.
    ENDLOOP.
  ENDMETHOD.

  METHOD read_text.
    " VERIFY LIVE: interface of SCWB_NOTE_READ and the type BCWBN_NOTE (component names of the key,
    " the short text and the long-text table). This is the only note-text reader the plan names.
    DATA ls_note TYPE bcwbn_note.
    rs_text-note = iv_note.
    rs_text-format = `html`. " VERIFY LIVE: html or ITF/plain lines; set `text` if plain.
    ls_note-key-numm = iv_note.
    CALL FUNCTION 'SCWB_NOTE_READ'
      EXPORTING  iv_read_short_text = abap_true
                 iv_read_long_text  = abap_true
      CHANGING   cs_note            = ls_note
      EXCEPTIONS OTHERS             = 1.
    IF sy-subrc <> 0.
      RETURN.
    ENDIF.
    rs_text-version = ls_note-key-versno.
    rs_text-language = ls_note-langu.
    rs_text-title = ls_note-stext.
    LOOP AT ls_note-long_text INTO DATA(ls_line).
      rs_text-text = rs_text-text && ls_line-tdline && cl_abap_char_utilities=>newline.
    ENDLOOP.
  ENDMETHOD.

ENDCLASS.
