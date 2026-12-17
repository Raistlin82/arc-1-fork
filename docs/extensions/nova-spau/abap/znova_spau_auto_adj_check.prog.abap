"! nova-spau auto-adjust-check contract 1
"! Nova SPAU support: runs SAP's RSUPG_AUTO_ADJ_SPAU in CHECK MODE ONLY (ADR-0013 of the ARC-1 fork).
"! DOCUMENTATION SAMPLE — ARC-1 never installs it. Basis creates it in the local package $ZNOVA of
"! the development system, see docs_page/nova-spau.md. The nova-spau extension runs it with
"! ctx.run.programRun (which cannot pass selection parameters), so the check-mode value is fixed HERE.
"!
"! INSTALL IT VERBATIM. The only change Basis makes is the value of c_check_parameter. The extension
"! compares the active code (comments, blank lines and indentation aside) with this canonical text
"! and refuses to run anything else.
"!
"! Refuses (prints outcome "refused", submits nothing) when:
"!  - c_check_parameter is still the placeholder VERIFY_ME (Basis has not verified it on this release);
"!  - this report is not in the local package c_local_package;
"!  - RSUPG_AUTO_ADJ_SPAU is not an executable report on this release (outcome "not_available");
"!  - the verified parameter is not a PARAMETER of the report's selection screen, or is a radio button.
"! The only SUBMIT passes exactly one selection row: the check-mode parameter = 'X'.
"! Output: one record per line, prefixed NOVA-SPAU| (see src/extensions/nova-spau/contract.ts).
REPORT znova_spau_auto_adj_check LINE-SIZE 1023 NO STANDARD PAGE HEADING.

CONSTANTS:
  c_service         TYPE string VALUE `nova-spau`,
  c_contract        TYPE i VALUE 1,
  c_local_package   TYPE devclass VALUE '$ZNOVA',
  c_this_report     TYPE progname VALUE 'ZNOVA_SPAU_AUTO_ADJ_CHECK',
  c_adjust_report   TYPE progname VALUE 'RSUPG_AUTO_ADJ_SPAU',
  " VERIFY LIVE: the check-mode (test run) PARAMETER of RSUPG_AUTO_ADJ_SPAU on this release
  " (the product note names p_check; not verified). While it is VERIFY_ME nothing is submitted.
  c_check_parameter TYPE rsscr_name VALUE 'VERIFY_ME',
  c_check_value     TYPE c LENGTH 1 VALUE 'X'.

TYPES ty_line TYPE c LENGTH 1024.

DATA lt_selection TYPE STANDARD TABLE OF rsparams WITH EMPTY KEY.

START-OF-SELECTION.
  PERFORM main.

FORM header USING iv_outcome TYPE string iv_message TYPE string iv_check_mode TYPE abap_bool.
  DATA lv_package TYPE devclass.
  DATA lv_release TYPE c LENGTH 10.
  SELECT SINGLE devclass FROM tadir INTO @lv_package
    WHERE pgmid = 'R3TR' AND object = 'PROG' AND obj_name = @c_this_report.
  SELECT SINGLE release FROM cvers INTO @lv_release WHERE component = 'SAP_BASIS'.
  DATA(lv_mode) = COND string( WHEN iv_check_mode = abap_true THEN `true` ELSE `false` ).
  DATA(lv_header) = |\{"service":"{ c_service }","contractVersion":{ c_contract },|
    && |"operation":"auto_adjust_check","servicePackage":"{ escape( val = CONV string( lv_package ) format = cl_abap_format=>e_json_string ) }",|
    && |"outcome":"{ iv_outcome }","message":"{ escape( val = iv_message format = cl_abap_format=>e_json_string ) }",|
    && |"sapRelease":"{ condense( CONV string( lv_release ) ) }","report":"{ c_adjust_report }",|
    && |"checkMode":{ lv_mode },"checkParameter":"{ condense( CONV string( c_check_parameter ) ) }"\}|.
  WRITE / |NOVA-SPAU\|H\|{ lv_header }|.
ENDFORM.

FORM refuse USING iv_outcome TYPE string iv_message TYPE string.
  PERFORM header USING iv_outcome iv_message abap_false.
  WRITE / |NOVA-SPAU\|E\|0|.
ENDFORM.

FORM main.
  DATA lv_own_package TYPE devclass.
  DATA lv_subc TYPE subc.
  DATA lt_info TYPE STANDARD TABLE OF rsel_info WITH EMPTY KEY.
  DATA lt_list TYPE STANDARD TABLE OF abaplist WITH EMPTY KEY.
  DATA lt_ascii TYPE STANDARD TABLE OF ty_line WITH EMPTY KEY.
  DATA lv_message TYPE string.

  IF c_check_parameter = 'VERIFY_ME'.
    PERFORM refuse USING `refused` `check-mode parameter not verified on this release (VERIFY_ME)`.
    RETURN.
  ENDIF.

  SELECT SINGLE devclass FROM tadir INTO @lv_own_package
    WHERE pgmid = 'R3TR' AND object = 'PROG' AND obj_name = @c_this_report.
  IF lv_own_package <> c_local_package.
    PERFORM refuse USING `refused` `this report is not in its local package`.
    RETURN.
  ENDIF.

  " The SAP report must exist on this release (S/4HANA or ECC) and be executable.
  SELECT SINGLE subc FROM trdir INTO @lv_subc WHERE name = @c_adjust_report.
  IF sy-subrc <> 0 OR lv_subc <> '1'.
    lv_message = |{ c_adjust_report } is not an executable report on this release|.
    PERFORM refuse USING `not_available` lv_message.
    RETURN.
  ENDIF.

  " The verified name must be a PARAMETER of its selection screen: SUBMIT ignores unknown names, which
  " would run the report with its defaults. VERIFY LIVE: function module and the fields of RSEL_INFO.
  CALL FUNCTION 'RS_REPORTSELECTIONS_INFO'
    EXPORTING
      report              = c_adjust_report
    TABLES
      field_info          = lt_info
    EXCEPTIONS
      no_selections       = 1
      report_not_existent = 2
      subroutine_pool     = 3
      OTHERS              = 4.
  IF sy-subrc <> 0 OR NOT line_exists( lt_info[ name = c_check_parameter kind = 'P' ] ).
    lv_message = |{ c_check_parameter } is not a parameter of { c_adjust_report }|.
    PERFORM refuse USING `refused` lv_message.
    RETURN.
  ENDIF.
  " A radio button is a parameter too (kind 'P'), but a single SUBMIT line does not deselect the other
  " buttons of its group, whose default could be a real adjustment: only a checkbox or a plain parameter
  " is accepted. VERIFY LIVE: the radio-button flag of RSEL_INFO (if the field differs, activation fails).
  IF lt_info[ name = c_check_parameter kind = 'P' ]-radio IS NOT INITIAL.
    lv_message = |{ c_check_parameter } is a radio button of { c_adjust_report }: check mode is not guaranteed|.
    PERFORM refuse USING `refused` lv_message.
    RETURN.
  ENDIF.

  lt_selection = VALUE #( ( selname = c_check_parameter kind = 'P' sign = 'I' option = 'EQ' low = c_check_value ) ).
  SUBMIT (c_adjust_report) WITH SELECTION-TABLE lt_selection AND RETURN EXPORTING LIST TO MEMORY.

  CALL FUNCTION 'LIST_FROM_MEMORY'
    TABLES
      listobject = lt_list
    EXCEPTIONS
      not_found  = 1
      OTHERS     = 2.
  IF sy-subrc <> 0.
    " VERIFY LIVE: whether the report writes a classic list at all (ALV or application log otherwise).
    PERFORM refuse USING `no_list` `the check ran but no classic list was captured (ALV or log output?)`.
    RETURN.
  ENDIF.
  CALL FUNCTION 'LIST_TO_ASCI'
    TABLES
      listasci   = lt_ascii
      listobject = lt_list
    EXCEPTIONS
      OTHERS     = 1.
  DATA(lv_ascii_rc) = sy-subrc.
  CALL FUNCTION 'LIST_FREE_MEMORY'
    TABLES
      listobject = lt_list.
  IF lv_ascii_rc <> 0.
    PERFORM refuse USING `no_list` `the check ran but its list could not be converted to text`.
    RETURN.
  ENDIF.

  PERFORM header USING `ok` lv_message abap_true.
  LOOP AT lt_ascii INTO DATA(lv_line).
    WRITE / |NOVA-SPAU\|L\|{ substring( val = CONV string( lv_line ) len = nmin( val1 = 1000 val2 = strlen( lv_line ) ) ) }|.
  ENDLOOP.
  WRITE / |NOVA-SPAU\|E\|{ lines( lt_ascii ) }|.
ENDFORM.
