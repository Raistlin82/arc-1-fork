"! Nova object-writer service: logic (ADR-0014 of the ARC-1 fork), contract version 1.
"! DOCUMENTATION SAMPLE — ARC-1 never installs, creates or deletes this class. Basis installs it
"! manually, in the local package $ZNOVA of the S/4HANA DEVELOPMENT system only, after the live
"! checks in docs_page/nova-object-writer.md. Every line marked "VERIFY LIVE" depends on SAP
"! interfaces (formal parameters, domain values) this repository has not verified on a real system.
"!
"! What it does: creates customer transactions with SAP's classic API RPY_TRANSACTION_INSERT and
"! writes/activates customer DDIC view definitions with DDIF_VIEW_PUT + DDIF_VIEW_ACTIVATE, always
"! on a modifiable workbench request. It never generates the SE54 maintenance dialog, never deletes,
"! never touches an SAP-namespace object and offers no generic function-module dispatcher.
CLASS zcl_nova_object_writer DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    TYPES: BEGIN OF ty_message,
             severity TYPE c LENGTH 1,
             text     TYPE string,
           END OF ty_message,
           ty_messages TYPE STANDARD TABLE OF ty_message WITH EMPTY KEY.

    TYPES: BEGIN OF ty_result,
             object_type        TYPE string,
             name               TYPE string,
             kind               TYPE string,
             outcome            TYPE string,
             package            TYPE devclass,
             transport          TYPE trkorr,
             activation         TYPE string,
             maintenance_dialog TYPE string,
             messages           TYPE ty_messages,
           END OF ty_result.

    TYPES: BEGIN OF ty_param,
             field TYPE string,
             value TYPE string,
           END OF ty_param,
           ty_params TYPE STANDARD TABLE OF ty_param WITH EMPTY KEY.

    TYPES: BEGIN OF ty_gui,
             html    TYPE abap_bool,
             java    TYPE abap_bool,
             windows TYPE abap_bool,
           END OF ty_gui.

    TYPES: BEGIN OF ty_transaction,
             kind                TYPE string,
             name                TYPE tcode,
             description         TYPE string,
             package             TYPE devclass,
             transport           TYPE trkorr,
             gui_support         TYPE ty_gui,
             program             TYPE progname,
             screen              TYPE n LENGTH 4,
             report_variant      TYPE variant,
             parent_transaction  TYPE tcode,
             skip_first_screen   TYPE abap_bool,
             parameters          TYPE ty_params,
             transaction_variant TYPE string,
           END OF ty_transaction.

    TYPES: BEGIN OF ty_view_field,
             name  TYPE string,
             table TYPE tabname,
             field TYPE fieldname,
             key   TYPE abap_bool,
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

    TYPES: BEGIN OF ty_view,
             operation          TYPE string,
             kind               TYPE string,
             name               TYPE viewname,
             description        TYPE string,
             package            TYPE devclass,
             transport          TYPE trkorr,
             maintenance_status TYPE string,
             delivery_class     TYPE string,
             base_tables        TYPE ty_tables,
             fields             TYPE ty_view_fields,
             joins              TYPE ty_joins,
             selections         TYPE ty_selections,
           END OF ty_view.

    CONSTANTS c_local_package TYPE devclass VALUE '$ZNOVA'.
    CONSTANTS c_handler_class TYPE sobj_name VALUE 'ZCL_NOVA_OBJECT_WRITER_HTTP'.
    "! Client roles (T000-CCCATEGORY) where the service may run: C = customizing/development.
    CONSTANTS c_allowed_client_roles TYPE string VALUE 'C'.

    "! Per-kind switches. Each stays abap_false until that kind's live qualification passed (FEAT-105);
    "! the extension has its own switch (NOVA_OBJECT_WRITER_KINDS). Both must be on.
    CONSTANTS c_verified_tran_report TYPE abap_bool VALUE abap_false.
    CONSTANTS c_verified_tran_dialog TYPE abap_bool VALUE abap_false.
    CONSTANTS c_verified_tran_parameter TYPE abap_bool VALUE abap_false.
    CONSTANTS c_verified_tran_variant TYPE abap_bool VALUE abap_false.
    CONSTANTS c_verified_view_database TYPE abap_bool VALUE abap_false.
    CONSTANTS c_verified_view_projection TYPE abap_bool VALUE abap_false.
    CONSTANTS c_verified_view_maintenance TYPE abap_bool VALUE abap_false.

    "! Package of the handler class as recorded in TADIR (filled by check_environment).
    DATA mv_service_package TYPE devclass READ-ONLY.

    "! Returns an empty string when the service may run here, else the refusal reason.
    METHODS check_environment RETURNING VALUE(rv_reason) TYPE string.

    METHODS create_transaction
      IMPORTING is_tran          TYPE ty_transaction
      RETURNING VALUE(rs_result) TYPE ty_result.

    METHODS write_view
      IMPORTING is_view          TYPE ty_view
      RETURNING VALUE(rs_result) TYPE ty_result.

  PRIVATE SECTION.
    METHODS kind_verified
      IMPORTING iv_kind            TYPE string
      RETURNING VALUE(rv_verified) TYPE abap_bool.
    "! Shared checks: kind switch, customer namespace, package, request, authorization.
    METHODS check_target
      IMPORTING iv_object_type   TYPE trobjtype
                iv_name          TYPE sobj_name
                iv_kind          TYPE string
                iv_package       TYPE devclass
                iv_transport     TYPE trkorr
                iv_activity      TYPE activ_auth
      RETURNING VALUE(rv_reason) TYPE string.
    METHODS is_customer_name
      IMPORTING iv_name            TYPE csequence
      RETURNING VALUE(rv_customer) TYPE abap_bool.
    METHODS existing_package
      IMPORTING iv_object_type    TYPE trobjtype
                iv_name           TYPE sobj_name
      RETURNING VALUE(rv_package) TYPE devclass.
    METHODS add_message
      IMPORTING iv_severity TYPE c
                iv_text     TYPE string
      CHANGING  cs_result   TYPE ty_result.
ENDCLASS.


CLASS zcl_nova_object_writer IMPLEMENTATION.

  METHOD check_environment.
    " 1. Development/customizing client only (a client-role check, not proof of the system role:
    "    installing the service only on the S/4 development system stays a Basis obligation).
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
  ENDMETHOD.

  METHOD kind_verified.
    rv_verified = SWITCH #( iv_kind
      WHEN `TRAN_REPORT` THEN c_verified_tran_report
      WHEN `TRAN_DIALOG` THEN c_verified_tran_dialog
      WHEN `TRAN_PARAMETER` THEN c_verified_tran_parameter
      WHEN `TRAN_VARIANT` THEN c_verified_tran_variant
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
      WHERE pgmid = 'R3TR' AND object = @iv_object_type AND obj_name = @iv_name.
  ENDMETHOD.

  METHOD check_target.
    IF kind_verified( iv_kind ) = abap_false.
      rv_reason = |kind { iv_kind } is switched off in this service (not yet qualified live)|.
      RETURN.
    ENDIF.
    IF is_customer_name( iv_name ) = abap_false.
      rv_reason = |{ iv_object_type } { iv_name } is not in a customer namespace|.
      RETURN.
    ENDIF.
    " Transportable customer package, never the service package.
    IF iv_package IS INITIAL OR iv_package(1) = '$' OR iv_package = c_local_package
        OR is_customer_name( iv_package ) = abap_false.
      rv_reason = |package { iv_package } is not a transportable customer package|.
      RETURN.
    ENDIF.
    " VERIFY LIVE: TDEVC-PDEVCLASS holds the transport layer; empty = not transportable.
    SELECT SINGLE pdevclass FROM tdevc INTO @DATA(lv_layer) WHERE devclass = @iv_package.
    IF sy-subrc <> 0 OR lv_layer IS INITIAL.
      rv_reason = |package { iv_package } does not exist or has no transport layer|.
      RETURN.
    ENDIF.
    " Modifiable workbench request (K), not a task and not released.
    SELECT SINGLE trfunction, trstatus FROM e070 INTO @DATA(ls_request) WHERE trkorr = @iv_transport.
    IF sy-subrc <> 0 OR ls_request-trfunction <> 'K' OR ls_request-trstatus <> 'D'.
      rv_reason = |{ iv_transport } is not a modifiable workbench request|.
      RETURN.
    ENDIF.
    " SAP authorization backstop for the calling user (principal propagation).
    AUTHORITY-CHECK OBJECT 'S_DEVELOP'
      ID 'DEVCLASS' FIELD iv_package
      ID 'OBJTYPE' FIELD iv_object_type
      ID 'OBJNAME' FIELD iv_name
      ID 'P_GROUP' DUMMY
      ID 'ACTVT' FIELD iv_activity.
    IF sy-subrc <> 0.
      rv_reason = |no S_DEVELOP authorization for { iv_object_type } { iv_name } in { iv_package }|.
      RETURN.
    ENDIF.
  ENDMETHOD.

  METHOD create_transaction.
    rs_result = VALUE #( object_type = `TRAN` name = is_tran-name kind = is_tran-kind
                         activation = `not_applicable` ).
    DATA(lv_reason) = check_target( iv_object_type = 'TRAN' iv_name = CONV #( is_tran-name )
                                    iv_kind = is_tran-kind iv_package = is_tran-package
                                    iv_transport = is_tran-transport iv_activity = '01' ).
    IF lv_reason IS INITIAL.
      SELECT SINGLE tcode FROM tstc INTO @DATA(lv_exists) WHERE tcode = @is_tran-name.
      IF sy-subrc = 0 OR existing_package( iv_object_type = 'TRAN' iv_name = CONV #( is_tran-name ) ) IS NOT INITIAL.
        lv_reason = |transaction { is_tran-name } already exists; this service only creates|.
      ENDIF.
    ENDIF.
    IF lv_reason IS NOT INITIAL.
      rs_result-outcome = `refused`.
      add_message( EXPORTING iv_severity = 'E' iv_text = lv_reason CHANGING cs_result = rs_result ).
      RETURN.
    ENDIF.

    " VERIFY LIVE (SE37, FUGR STRAN_DT_API): every formal parameter name below, the transaction-type
    " codes and the TABLES type of PARAM_VALUES. A kind stays switched off until this call worked
    " for it on the target release.
    DATA lv_type TYPE c LENGTH 1.
    DATA lt_param_values TYPE STANDARD TABLE OF rsparam WITH EMPTY KEY.
    CASE is_tran-kind.
      WHEN `TRAN_REPORT`.
        lv_type = 'R'.
      WHEN `TRAN_DIALOG`.
        lv_type = 'D'.
      WHEN `TRAN_PARAMETER`.
        lv_type = 'P'.
        LOOP AT is_tran-parameters INTO DATA(ls_param).
          " VERIFY LIVE: field names of the PARAM_VALUES line type.
          APPEND VALUE #( selname = ls_param-field low = ls_param-value ) TO lt_param_values.
        ENDLOOP.
      WHEN `TRAN_VARIANT`.
        lv_type = 'V'.
      WHEN OTHERS.
        rs_result-outcome = `refused`.
        add_message( EXPORTING iv_severity = 'E' iv_text = `unknown transaction kind` CHANGING cs_result = rs_result ).
        RETURN.
    ENDCASE.

    DATA(lv_variant) = COND string( WHEN is_tran-kind = `TRAN_VARIANT` THEN is_tran-transaction_variant
                                    ELSE CONV string( is_tran-report_variant ) ).
    CALL FUNCTION 'RPY_TRANSACTION_INSERT'
      EXPORTING
        transaction             = is_tran-name
        program                 = is_tran-program
        dynpro                  = is_tran-screen
        language                = sy-langu
        development_class       = is_tran-package
        transport_number        = is_tran-transport
        transaction_type        = lv_type
        shorttext               = is_tran-description
        called_transaction      = is_tran-parent_transaction
        called_transaction_skip = is_tran-skip_first_screen
        variant                 = lv_variant
        html_enabled            = is_tran-gui_support-html
        java_enabled            = is_tran-gui_support-java
        wingui_enabled          = is_tran-gui_support-windows
      TABLES
        param_values            = lt_param_values
      EXCEPTIONS
        cancelled               = 1
        already_exist           = 2
        permission_error        = 3
        name_not_allowed        = 4
        name_conflict           = 5
        illegal_type            = 6
        object_inconsistent     = 7
        db_access_error         = 8
        OTHERS                  = 9.
    IF sy-subrc <> 0.
      rs_result-outcome = `failed`.
      add_message( EXPORTING iv_severity = 'E'
                             iv_text = |RPY_TRANSACTION_INSERT failed (sy-subrc { sy-subrc })|
                   CHANGING cs_result = rs_result ).
      RETURN.
    ENDIF.
    " Read back: the object must now exist in the requested package.
    IF existing_package( iv_object_type = 'TRAN' iv_name = CONV #( is_tran-name ) ) <> is_tran-package.
      rs_result-outcome = `failed`.
      add_message( EXPORTING iv_severity = 'E'
                             iv_text = `transaction not found in TADIR with the requested package after insert`
                   CHANGING cs_result = rs_result ).
      RETURN.
    ENDIF.
    rs_result-outcome = `created`.
    rs_result-package = is_tran-package.
    rs_result-transport = is_tran-transport.
  ENDMETHOD.

  METHOD write_view.
    rs_result = VALUE #( object_type = `VIEW` name = is_view-name kind = is_view-kind ).
    DATA(lv_activity) = COND activ_auth( WHEN is_view-operation = `create` THEN '01' ELSE '02' ).
    DATA(lv_reason) = check_target( iv_object_type = 'VIEW' iv_name = CONV #( is_view-name )
                                    iv_kind = is_view-kind iv_package = is_view-package
                                    iv_transport = is_view-transport iv_activity = lv_activity ).
    IF lv_reason IS INITIAL.
      DATA(lv_existing) = existing_package( iv_object_type = 'VIEW' iv_name = CONV #( is_view-name ) ).
      IF is_view-operation = `create` AND lv_existing IS NOT INITIAL.
        lv_reason = |view { is_view-name } already exists in { lv_existing }|.
      ELSEIF is_view-operation = `update` AND lv_existing <> is_view-package.
        lv_reason = |view { is_view-name } is not in package { is_view-package }|.
      ELSEIF is_view-operation <> `create` AND is_view-operation <> `update`.
        lv_reason = `operation must be create or update`.
      ENDIF.
    ENDIF.
    IF lv_reason IS NOT INITIAL.
      rs_result-outcome = `refused`.
      add_message( EXPORTING iv_severity = 'E' iv_text = lv_reason CHANGING cs_result = rs_result ).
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
    ls_dd25v-viewgrant = SWITCH #( is_view-maintenance_status
      WHEN `read_only` THEN 'R'
      WHEN `read_change` THEN ' '
      WHEN `read_change_restricted` THEN 'U'
      ELSE ' ' ).
    ls_dd25v-customauth = is_view-delivery_class.
    LOOP AT is_view-base_tables INTO DATA(lv_table).
      APPEND VALUE #( viewname = is_view-name tabname = lv_table tabpos = sy-tabix ) TO lt_dd26v.
    ENDLOOP.
    LOOP AT is_view-fields INTO DATA(ls_field).
      APPEND VALUE #( viewname = is_view-name objpos = sy-tabix viewfield = ls_field-name
                      tabname = ls_field-table fieldname = ls_field-field keyflag = ls_field-key )
        TO lt_dd27p.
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

    " Record the object on the request first (classic API RS_CORR_INSERT). VERIFY LIVE: parameters.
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
                   CHANGING cs_result = rs_result ).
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
                   CHANGING cs_result = rs_result ).
      RETURN.
    ENDIF.
    rs_result-outcome = COND #( WHEN is_view-operation = `create` THEN `created` ELSE `updated` ).
    rs_result-package = is_view-package.
    rs_result-transport = is_view-transport.
    IF is_view-kind = `VIEW_MAINTENANCE`.
      rs_result-maintenance_dialog = `not_generated`.
      add_message( EXPORTING iv_severity = 'W'
                             iv_text = `the SE54 maintenance dialog is not generated by this service`
                   CHANGING cs_result = rs_result ).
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
    rs_result-activation = COND #( WHEN sy-subrc = 0 AND lv_rc = 0 THEN `active`
                                   WHEN sy-subrc = 0 AND lv_rc = 4 THEN `active`
                                   ELSE `failed` ).
    IF rs_result-activation = `failed`.
      add_message( EXPORTING iv_severity = 'E'
                             iv_text = |view saved inactive: activation failed (sy-subrc { sy-subrc }, rc { lv_rc })|
                   CHANGING cs_result = rs_result ).
    ELSEIF lv_rc = 4.
      add_message( EXPORTING iv_severity = 'W' iv_text = `activated with warnings`
                   CHANGING cs_result = rs_result ).
    ENDIF.
  ENDMETHOD.

  METHOD add_message.
    APPEND VALUE #( severity = iv_severity text = iv_text ) TO cs_result-messages.
  ENDMETHOD.

ENDCLASS.
