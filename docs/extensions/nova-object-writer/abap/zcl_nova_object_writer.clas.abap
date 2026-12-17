"! Nova object-writer service: logic (ADR-0014 of the ARC-1 fork), contract version 1.
"! DOCUMENTATION SAMPLE — ARC-1 never installs, creates or deletes this class. Basis installs it
"! manually, in the local package $ZNOVA of the S/4HANA development system only (never on ECC without
"! a product-owner decision) after the live checks in docs_page/nova-object-writer.md. Every line marked
"! "VERIFY LIVE" depends on SAP interfaces this repository has not verified on a real system.
"!
"! What it does: reads one classic DDIC view with SAP's classic API DDIF_VIEW_GET and returns it in
"! the canonical Nova format; writes a customer view with RS_CORR_INSERT + DDIF_VIEW_PUT and activates
"! it with DDIF_VIEW_ACTIVATE, always on a modifiable workbench request of the caller. It never
"! generates the SE54 maintenance dialog, never deletes, never writes an SAP-namespace object and
"! offers no generic function-module dispatcher.
CLASS zcl_nova_object_writer DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    TYPES: BEGIN OF ty_message,
             severity TYPE c LENGTH 1,
             text     TYPE string,
           END OF ty_message,
           ty_messages TYPE STANDARD TABLE OF ty_message WITH EMPTY KEY.

    TYPES: BEGIN OF ty_view_field,
             name             TYPE string,
             table            TYPE tabname,
             field            TYPE fieldname,
             key              TYPE abap_bool,
             data_element     TYPE rollname,
             maintenance_flag TYPE string,
           END OF ty_view_field,
           ty_view_fields TYPE STANDARD TABLE OF ty_view_field WITH EMPTY KEY.
    TYPES: BEGIN OF ty_join,
             left_table  TYPE tabname,
             left_field  TYPE fieldname,
             right_table TYPE tabname,
             right_field TYPE fieldname,
           END OF ty_join,
           ty_joins TYPE STANDARD TABLE OF ty_join WITH EMPTY KEY.
    TYPES: BEGIN OF ty_selection,
             table     TYPE tabname,
             field     TYPE fieldname,
             operator  TYPE string,
             value     TYPE string,
             connector TYPE string,
           END OF ty_selection,
           ty_selections TYPE STANDARD TABLE OF ty_selection WITH EMPTY KEY.
    TYPES ty_tables TYPE STANDARD TABLE OF tabname WITH EMPTY KEY.

    "! The canonical definition (same keys as the extension's contract, camelCase in JSON).
    TYPES: BEGIN OF ty_definition,
             kind               TYPE string,
             description        TYPE string,
             maintenance_status TYPE string,
             delivery_class     TYPE string,
             base_tables        TYPE ty_tables,
             fields             TYPE ty_view_fields,
             joins              TYPE ty_joins,
             selections         TYPE ty_selections,
           END OF ty_definition.

    "! A write request: the definition plus its target.
    TYPES: BEGIN OF ty_write.
             INCLUDE TYPE ty_definition.
    TYPES:   operation        TYPE string,
             expected_version TYPE string,
             name             TYPE viewname,
             package   TYPE devclass,
             transport TYPE trkorr,
           END OF ty_write.

    TYPES: BEGIN OF ty_read_result,
             name             TYPE string,
             exists           TYPE abap_bool,
             package          TYPE devclass,
             activation_state TYPE string,
             version_token    TYPE string,
             definition       TYPE ty_definition,
             messages         TYPE ty_messages,
           END OF ty_read_result.

    TYPES: BEGIN OF ty_write_result,
             object_type        TYPE string,
             name               TYPE string,
             kind               TYPE string,
             outcome            TYPE string,
             package            TYPE devclass,
             transport          TYPE trkorr,
             activation         TYPE string,
             maintenance_dialog TYPE string,
             messages           TYPE ty_messages,
           END OF ty_write_result.

    CONSTANTS c_local_package TYPE devclass VALUE '$ZNOVA'.
    CONSTANTS c_handler_class TYPE sobj_name VALUE 'ZCL_NOVA_OBJECT_WRITER_HTTP'.
    CONSTANTS c_logic_class TYPE sobj_name VALUE 'ZCL_NOVA_OBJECT_WRITER'.
    "! Client roles (T000-CCCATEGORY) where the service may run: C = customizing/development.
    CONSTANTS c_allowed_client_roles TYPE string VALUE 'C'.
    "! abap_false: written views may use customer basis tables only (matches the extension default).
    CONSTANTS c_allow_sap_base_tables TYPE abap_bool VALUE abap_false.

    "! Per-kind write switches. Each stays abap_false until that kind's live qualification passed
    "! (FEAT-105); the extension has its own switch (NOVA_OBJECT_WRITER_KINDS). Both must be on.
    "! Reads are never switched.
    CONSTANTS c_verified_view_database TYPE abap_bool VALUE abap_false.
    CONSTANTS c_verified_view_projection TYPE abap_bool VALUE abap_false.
    CONSTANTS c_verified_view_maintenance TYPE abap_bool VALUE abap_false.

    "! Package of the service classes as recorded in TADIR (filled by check_environment).
    DATA mv_service_package TYPE devclass READ-ONLY.

    "! Returns an empty string when the service may run here, else the refusal reason.
    METHODS check_environment RETURNING VALUE(rv_reason) TYPE string.

    METHODS read_view
      IMPORTING iv_name          TYPE viewname
      RETURNING VALUE(rs_result) TYPE ty_read_result.

    METHODS write_view
      IMPORTING is_view          TYPE ty_write
      RETURNING VALUE(rs_result) TYPE ty_write_result.

  PRIVATE SECTION.
    METHODS kind_verified
      IMPORTING iv_kind            TYPE string
      RETURNING VALUE(rv_verified) TYPE abap_bool.
    METHODS check_target
      IMPORTING is_view          TYPE ty_write
                iv_activity      TYPE activ_auth
      RETURNING VALUE(rv_reason) TYPE string.
    METHODS is_customer_name
      IMPORTING iv_name            TYPE csequence
      RETURNING VALUE(rv_customer) TYPE abap_bool.
    METHODS existing_package
      IMPORTING iv_name           TYPE csequence
      RETURNING VALUE(rv_package) TYPE devclass.
    "! Change token of the stored definition: newest DD25L row's date and time (VERIFY LIVE that
    "! every DDIC save of a view updates them).
    METHODS version_token
      IMPORTING iv_name         TYPE csequence
      RETURNING VALUE(rv_token) TYPE string.
    METHODS add_message
      IMPORTING iv_severity TYPE c
                iv_text     TYPE string
      CHANGING  ct_messages TYPE ty_messages.
ENDCLASS.


CLASS zcl_nova_object_writer IMPLEMENTATION.

  METHOD check_environment.
    " 1. Development/customizing client only (a client-role check, not proof of the system role:
    "    installing the service only on development systems stays a Basis obligation).
    SELECT SINGLE cccategory FROM t000 INTO @DATA(lv_role) WHERE mandt = @sy-mandt.
    IF sy-subrc <> 0 OR lv_role IS INITIAL OR c_allowed_client_roles NS lv_role.
      rv_reason = |client { sy-mandt } is not a development client (role '{ lv_role }')|.
      RETURN.
    ENDIF.
    " 2. BOTH service classes (handler and this logic class) must sit in the local package.
    SELECT SINGLE devclass FROM tadir INTO @mv_service_package
      WHERE pgmid = 'R3TR' AND object = 'CLAS' AND obj_name = @c_handler_class.
    SELECT SINGLE devclass FROM tadir INTO @DATA(lv_logic_package)
      WHERE pgmid = 'R3TR' AND object = 'CLAS' AND obj_name = @c_logic_class.
    IF mv_service_package <> c_local_package OR lv_logic_package <> c_local_package.
      rv_reason = |service classes are not both in the local package { c_local_package }|.
      RETURN.
    ENDIF.
  ENDMETHOD.

  METHOD kind_verified.
    rv_verified = SWITCH #( iv_kind
      WHEN `VIEW_DATABASE` THEN c_verified_view_database
      WHEN `VIEW_PROJECTION` THEN c_verified_view_projection
      WHEN `VIEW_MAINTENANCE` THEN c_verified_view_maintenance
      ELSE abap_false ).
  ENDMETHOD.

  METHOD is_customer_name.
    IF iv_name IS INITIAL.
      RETURN.
    ENDIF.
    IF iv_name(1) = 'Z' OR iv_name(1) = 'Y'.
      rv_customer = abap_true.
      RETURN.
    ENDIF.
    " /NAMESPACE/ names: only namespaces this system may modify as a customer.
    " VERIFY LIVE: TRNSPACE-EDITFLAG = 'X' and ROLE = 'C' mark a modifiable customer namespace here.
    IF iv_name(1) = '/'.
      FIND REGEX `^(/[A-Z0-9_]+/)` IN iv_name SUBMATCHES DATA(lv_namespace).
      IF sy-subrc = 0.
        SELECT SINGLE editflag FROM trnspace INTO @DATA(lv_edit)
          WHERE namespace = @lv_namespace AND role = 'C'.
        rv_customer = xsdbool( sy-subrc = 0 AND lv_edit = 'X' ).
      ENDIF.
    ENDIF.
  ENDMETHOD.

  METHOD existing_package.
    SELECT SINGLE devclass FROM tadir INTO @rv_package
      WHERE pgmid = 'R3TR' AND object = 'VIEW' AND obj_name = @iv_name.
  ENDMETHOD.

  METHOD version_token.
    SELECT as4local, as4date, as4time FROM dd25l INTO TABLE @DATA(lt_rows) WHERE viewname = @iv_name.
    SORT lt_rows BY as4date DESCENDING as4time DESCENDING.
    READ TABLE lt_rows INTO DATA(ls_row) INDEX 1.
    IF sy-subrc = 0.
      rv_token = |{ ls_row-as4date }{ ls_row-as4time }{ ls_row-as4local }|.
    ENDIF.
  ENDMETHOD.

  METHOD read_view.
    rs_result-name = iv_name.
    " Display authorization of the caller for the view (principal propagation).
    AUTHORITY-CHECK OBJECT 'S_DEVELOP'
      ID 'DEVCLASS' DUMMY
      ID 'OBJTYPE' FIELD 'VIEW'
      ID 'OBJNAME' FIELD iv_name
      ID 'P_GROUP' DUMMY
      ID 'ACTVT' FIELD '03'.
    IF sy-subrc <> 0.
      add_message( EXPORTING iv_severity = 'E' iv_text = `no S_DEVELOP display authorization for this view`
                   CHANGING ct_messages = rs_result-messages ).
      RETURN.
    ENDIF.
    rs_result-package = existing_package( iv_name ).

    " VERIFY LIVE (SE37 DDIF_VIEW_GET): parameters, the GOTSTATE values and the DD27P/DD28V fields
    " used below (ROLLNAMEVI replacement data element, RDONLY maintenance flag, CONSTANTS, AND_OR).
    DATA ls_dd25v TYPE dd25v.
    DATA lt_dd26v TYPE STANDARD TABLE OF dd26v WITH EMPTY KEY.
    DATA lt_dd27p TYPE STANDARD TABLE OF dd27p WITH EMPTY KEY.
    DATA lt_dd28j TYPE STANDARD TABLE OF dd28j WITH EMPTY KEY.
    DATA lt_dd28v TYPE STANDARD TABLE OF dd28v WITH EMPTY KEY.
    DATA lv_state TYPE ddgotstate.
    CALL FUNCTION 'DDIF_VIEW_GET'
      EXPORTING
        name          = iv_name
        state         = 'M'
        langu         = sy-langu   " the description language: pass the same to Custom_NovaViewReadDdic
      IMPORTING
        gotstate      = lv_state
        dd25v_wa      = ls_dd25v
      TABLES
        dd26v_tab     = lt_dd26v
        dd27p_tab     = lt_dd27p
        dd28j_tab     = lt_dd28j
        dd28v_tab     = lt_dd28v
      EXCEPTIONS
        illegal_input = 1
        OTHERS        = 2.
    IF sy-subrc <> 0 OR lv_state IS INITIAL.
      rs_result-exists = abap_false.
      RETURN.
    ENDIF.
    rs_result-exists = abap_true.
    " State 'M' returns the newest version: VERIFY LIVE that GOTSTATE is 'A' only when no inactive
    " version exists. The extension updates only views read as `active`.
    rs_result-activation_state = COND #( WHEN lv_state = 'A' THEN `active` ELSE `active_with_inactive_version` ).
    rs_result-version_token = version_token( iv_name ).

    DATA(ls_def) = VALUE ty_definition(
      kind = SWITCH #( ls_dd25v-viewclass
               WHEN 'D' THEN `VIEW_DATABASE`
               WHEN 'P' THEN `VIEW_PROJECTION`
               WHEN 'C' THEN `VIEW_MAINTENANCE` )
      description = ls_dd25v-ddtext
      maintenance_status = SWITCH #( ls_dd25v-viewgrant
               WHEN 'R' THEN `read_only`
               WHEN 'U' THEN `read_change_restricted`
               ELSE `read_change` )
      delivery_class = COND #( WHEN ls_dd25v-viewclass = 'C' THEN CONV string( ls_dd25v-customauth ) ) ).
    IF ls_def-kind IS INITIAL.
      " Help views and other classes are outside the contract.
      add_message( EXPORTING iv_severity = 'E'
                             iv_text = |view class { ls_dd25v-viewclass } is not supported|
                   CHANGING ct_messages = rs_result-messages ).
      " The view exists; only its definition is outside the contract (same as the DDIC-table read).
      RETURN.
    ENDIF.
    SORT lt_dd26v BY tabpos.
    LOOP AT lt_dd26v INTO DATA(ls_dd26v).
      APPEND ls_dd26v-tabname TO ls_def-base_tables.
    ENDLOOP.
    SORT lt_dd27p BY objpos.
    LOOP AT lt_dd27p INTO DATA(ls_dd27p).
      APPEND VALUE #( name = ls_dd27p-viewfield table = ls_dd27p-tabname field = ls_dd27p-fieldname
                      key = xsdbool( ls_dd27p-keyflag = 'X' ) data_element = ls_dd27p-rollnamevi
                      maintenance_flag = ls_dd27p-rdonly ) TO ls_def-fields.
    ENDLOOP.
    " VERIFY LIVE: maintenance views may hold their joins as foreign-key relations in DD26V
    " (FORTABNAME/FORFIELD) instead of DD28J; map both on the release.
    LOOP AT lt_dd28j INTO DATA(ls_dd28j).
      APPEND VALUE #( left_table = ls_dd28j-ltab left_field = ls_dd28j-lfield
                      right_table = ls_dd28j-rtab right_field = ls_dd28j-rfield ) TO ls_def-joins.
    ENDLOOP.
    LOOP AT lt_dd28v INTO DATA(ls_dd28v).
      " Strip the outer quotes, then unescape doubled quotes (same as the extension's DDIC-table read).
      DATA(lv_value) = CONV string( ls_dd28v-constants ).
      IF strlen( lv_value ) >= 2 AND substring( val = lv_value len = 1 ) = `'`
          AND substring( val = lv_value off = strlen( lv_value ) - 1 len = 1 ) = `'`.
        lv_value = substring( val = lv_value off = 1 len = strlen( lv_value ) - 2 ).
      ENDIF.
      REPLACE ALL OCCURRENCES OF `''` IN lv_value WITH `'`.
      APPEND VALUE #( table = ls_dd28v-tabname field = ls_dd28v-fieldname operator = ls_dd28v-operator
                      value = lv_value connector = COND #( WHEN ls_dd28v-and_or = 'OR' THEN `OR` ELSE `AND` ) )
        TO ls_def-selections.
    ENDLOOP.
    rs_result-definition = ls_def.
  ENDMETHOD.

  METHOD check_target.
    IF kind_verified( is_view-kind ) = abap_false.
      rv_reason = |kind { is_view-kind } is switched off in this service (not yet qualified live)|.
      RETURN.
    ENDIF.
    IF is_customer_name( is_view-name ) = abap_false.
      rv_reason = |VIEW { is_view-name } is not in a customer namespace|.
      RETURN.
    ENDIF.
    IF c_allow_sap_base_tables = abap_false.
      LOOP AT is_view-base_tables INTO DATA(lv_table).
        IF is_customer_name( lv_table ) = abap_false.
          rv_reason = |basis table { lv_table } is not a customer table|.
          RETURN.
        ENDIF.
      ENDLOOP.
    ENDIF.
    " Transportable customer package, never the service package.
    IF is_view-package IS INITIAL OR is_view-package(1) = '$' OR is_view-package = c_local_package
        OR is_customer_name( is_view-package ) = abap_false.
      rv_reason = |package { is_view-package } is not a transportable customer package|.
      RETURN.
    ENDIF.
    " VERIFY LIVE: TDEVC-PDEVCLASS holds the transport layer; empty = not transportable.
    SELECT SINGLE pdevclass FROM tdevc INTO @DATA(lv_layer) WHERE devclass = @is_view-package.
    IF sy-subrc <> 0 OR lv_layer IS INITIAL.
      rv_reason = |package { is_view-package } does not exist or has no transport layer|.
      RETURN.
    ENDIF.
    " Modifiable workbench request (K), owned by the caller or holding a modifiable task of the caller.
    SELECT SINGLE trfunction, trstatus, as4user FROM e070 INTO @DATA(ls_request)
      WHERE trkorr = @is_view-transport.
    IF sy-subrc <> 0 OR ls_request-trfunction <> 'K' OR ls_request-trstatus <> 'D'.
      rv_reason = |{ is_view-transport } is not a modifiable workbench request|.
      RETURN.
    ENDIF.
    IF ls_request-as4user <> sy-uname.
      SELECT COUNT(*) FROM e070 WHERE strkorr = @is_view-transport AND as4user = @sy-uname AND trstatus = 'D'.
      IF sy-dbcnt = 0.
        rv_reason = |{ is_view-transport } has no modifiable task of user { sy-uname }|.
        RETURN.
      ENDIF.
    ENDIF.
    " SAP authorization backstop for the calling user (principal propagation).
    AUTHORITY-CHECK OBJECT 'S_DEVELOP'
      ID 'DEVCLASS' FIELD is_view-package
      ID 'OBJTYPE' FIELD 'VIEW'
      ID 'OBJNAME' FIELD is_view-name
      ID 'P_GROUP' DUMMY
      ID 'ACTVT' FIELD iv_activity.
    IF sy-subrc <> 0.
      rv_reason = |no S_DEVELOP authorization for VIEW { is_view-name } in { is_view-package }|.
      RETURN.
    ENDIF.
  ENDMETHOD.

  METHOD write_view.
    rs_result = VALUE #( object_type = `VIEW` name = is_view-name kind = is_view-kind ).
    DATA(lv_activity) = COND activ_auth( WHEN is_view-operation = `create` THEN '01' ELSE '02' ).
    DATA(lv_reason) = check_target( is_view = is_view iv_activity = lv_activity ).
    IF lv_reason IS INITIAL.
      DATA(lv_existing) = existing_package( is_view-name ).
      IF is_view-operation = `create` AND lv_existing IS NOT INITIAL.
        lv_reason = |view { is_view-name } already exists in { lv_existing }|.
      ELSEIF is_view-operation = `update` AND lv_existing <> is_view-package.
        lv_reason = |view { is_view-name } is not in package { is_view-package }|.
      ELSEIF is_view-operation = `update` AND ( is_view-expected_version IS INITIAL
          OR is_view-expected_version <> version_token( is_view-name ) ).
        " Re-checked right before the write: narrows, does not close, the window since the read.
        lv_reason = |view { is_view-name } changed since it was read; read it again|.
      ELSEIF is_view-operation <> `create` AND is_view-operation <> `update`.
        lv_reason = `operation must be create or update`.
      ENDIF.
    ENDIF.
    IF lv_reason IS INITIAL AND is_view-operation = `update`.
      SELECT SINGLE viewclass FROM dd25l INTO @DATA(lv_class) WHERE viewname = @is_view-name AND as4local = 'A'.
      IF lv_class <> SWITCH #( is_view-kind WHEN `VIEW_DATABASE` THEN 'D' WHEN `VIEW_PROJECTION` THEN 'P'
                                             WHEN `VIEW_MAINTENANCE` THEN 'C' ).
        lv_reason = `an update may not change the view class`.
      ENDIF.
    ENDIF.
    IF lv_reason IS NOT INITIAL.
      rs_result-outcome = `refused`.
      add_message( EXPORTING iv_severity = 'E' iv_text = lv_reason CHANGING ct_messages = rs_result-messages ).
      RETURN.
    ENDIF.

    " Build the DDIC definition. VERIFY LIVE: DD25L-VIEWCLASS values (D database, P projection,
    " C maintenance), DD25L-VIEWGRANT values and the DD26V/DD27P/DD28J/DD28V field names on the release.
    DATA ls_dd25v TYPE dd25v.
    DATA lt_dd26v TYPE STANDARD TABLE OF dd26v WITH EMPTY KEY.
    DATA lt_dd27p TYPE STANDARD TABLE OF dd27p WITH EMPTY KEY.
    DATA lt_dd28j TYPE STANDARD TABLE OF dd28j WITH EMPTY KEY.
    DATA lt_dd28v TYPE STANDARD TABLE OF dd28v WITH EMPTY KEY.
    ls_dd25v-viewname = is_view-name.
    ls_dd25v-ddlanguage = sy-langu.
    ls_dd25v-ddtext = is_view-description.
    ls_dd25v-roottab = is_view-base_tables[ 1 ].
    ls_dd25v-viewclass = SWITCH #( is_view-kind
      WHEN `VIEW_DATABASE` THEN 'D'
      WHEN `VIEW_PROJECTION` THEN 'P'
      WHEN `VIEW_MAINTENANCE` THEN 'C' ).
    " Default read-only: only an explicit request opens a view for changes.
    ls_dd25v-viewgrant = SWITCH #( is_view-maintenance_status
      WHEN `read_change` THEN ' '
      WHEN `read_change_restricted` THEN 'U'
      ELSE 'R' ).
    ls_dd25v-customauth = is_view-delivery_class.
    LOOP AT is_view-base_tables INTO DATA(lv_table).
      APPEND VALUE #( viewname = is_view-name tabname = lv_table tabpos = sy-tabix ) TO lt_dd26v.
    ENDLOOP.
    LOOP AT is_view-fields INTO DATA(ls_field).
      APPEND VALUE #( viewname = is_view-name objpos = sy-tabix viewfield = ls_field-name
                      tabname = ls_field-table fieldname = ls_field-field keyflag = ls_field-key
                      rollnamevi = ls_field-data_element rdonly = ls_field-maintenance_flag ) TO lt_dd27p.
    ENDLOOP.
    LOOP AT is_view-joins INTO DATA(ls_join).
      APPEND VALUE #( viewname = is_view-name position = sy-tabix
                      ltab = ls_join-left_table lfield = ls_join-left_field operator = '='
                      rtab = ls_join-right_table rfield = ls_join-right_field ) TO lt_dd28j.
    ENDLOOP.
    LOOP AT is_view-selections INTO DATA(ls_sel).
      " The value is quoted here; the extension allows no quote in it.
      APPEND VALUE #( condname = is_view-name position = sy-tabix tabname = ls_sel-table
                      fieldname = ls_sel-field operator = ls_sel-operator
                      constants = |'{ ls_sel-value }'| and_or = ls_sel-connector ) TO lt_dd28v.
    ENDLOOP.

    " Record the object on the request first (classic API RS_CORR_INSERT). VERIFY LIVE: parameters
    " and whether OBJECT_CLASS 'DICT' needs the object type passed explicitly.
    CALL FUNCTION 'RS_CORR_INSERT'
      EXPORTING
        object              = CONV char40( is_view-name )
        object_class        = 'DICT'
        mode                = COND char1( WHEN is_view-operation = `create` THEN 'I' ELSE 'M' )
        global_lock         = abap_true
        devclass            = is_view-package
        korrnum             = is_view-transport
        suppress_dialog     = abap_true
      EXCEPTIONS
        cancelled           = 1
        permission_failure  = 2
        unknown_objectclass = 3
        OTHERS              = 4.
    IF sy-subrc <> 0.
      rs_result-outcome = `failed`.
      add_message( EXPORTING iv_severity = 'E'
                             iv_text = |RS_CORR_INSERT failed (sy-subrc { sy-subrc })|
                   CHANGING ct_messages = rs_result-messages ).
      RETURN.
    ENDIF.

    CALL FUNCTION 'DDIF_VIEW_PUT'
      EXPORTING
        name              = is_view-name
        dd25v_wa          = ls_dd25v
      TABLES
        dd26v_tab         = lt_dd26v
        dd27p_tab         = lt_dd27p
        dd28j_tab         = lt_dd28j
        dd28v_tab         = lt_dd28v
      EXCEPTIONS
        view_not_found    = 1
        name_inconsistent = 2
        view_inconsistent = 3
        put_failure       = 4
        put_refused       = 5
        OTHERS            = 6.
    IF sy-subrc <> 0.
      rs_result-outcome = `failed`.
      add_message( EXPORTING iv_severity = 'E'
                             iv_text = |DDIF_VIEW_PUT failed (sy-subrc { sy-subrc })|
                   CHANGING ct_messages = rs_result-messages ).
      RETURN.
    ENDIF.
    rs_result-outcome = COND #( WHEN is_view-operation = `create` THEN `created` ELSE `updated` ).
    rs_result-package = is_view-package.
    rs_result-transport = is_view-transport.
    IF is_view-kind = `VIEW_MAINTENANCE`.
      rs_result-maintenance_dialog = `not_generated`.
      add_message( EXPORTING iv_severity = 'W'
                             iv_text = `the SE54 maintenance dialog is not generated by this service`
                   CHANGING ct_messages = rs_result-messages ).
    ENDIF.

    " Activation. DDIF_VIEW_ACTIVATE is NOT in SAP's classic-API list (internal); VERIFY LIVE its
    " interface, or replace it with the classic API RS_DD_CHECK_ACTIVATE after checking that one.
    DATA lv_rc TYPE sysubrc.
    CALL FUNCTION 'DDIF_VIEW_ACTIVATE'
      EXPORTING
        name        = is_view-name
      IMPORTING
        rc          = lv_rc
      EXCEPTIONS
        not_found   = 1
        put_failure = 2
        OTHERS      = 3.
    rs_result-activation = COND #( WHEN sy-subrc = 0 AND lv_rc <= 4 THEN `active` ELSE `failed` ).
    IF rs_result-activation = `failed`.
      add_message( EXPORTING iv_severity = 'E'
                             iv_text = |view saved inactive: activation failed (sy-subrc { sy-subrc }, rc { lv_rc })|
                   CHANGING ct_messages = rs_result-messages ).
    ELSEIF lv_rc = 4.
      add_message( EXPORTING iv_severity = 'W' iv_text = `activated with warnings`
                   CHANGING ct_messages = rs_result-messages ).
    ENDIF.
  ENDMETHOD.

  METHOD add_message.
    APPEND VALUE #( severity = iv_severity text = iv_text ) TO ct_messages.
  ENDMETHOD.

ENDCLASS.
