"! Nova retrofit service: logic (ADR-0015 of the ARC-1 fork), contract version 1.
"! DOCUMENTATION SAMPLE — ARC-1 never installs it. Basis creates it in the local package $ZNOVA of
"! the S/4HANA DEVELOPMENT system only, see docs_page/nova-retrofit.md.
"!
"! Retrofit of an ECC change request that is already released (cofile and data file in the transport
"! directory): preview it, import it into this system, then record its objects in a target request.
"! Only customer-namespace objects; SAP notes, correction instructions and SAP objects are refused
"! (a person handles them). The ECC source system is never called or written to.
"!
"! Every SAP function module below is marked VERIFY LIVE: its name, parameters and types must be
"! confirmed on the customer's release before c_live_qualified is set to abap_true.
CLASS zcl_nova_retrofit DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    TYPES: BEGIN OF ty_object,
             pgmid   TYPE pgmid,
             type    TYPE trobjtype,
             name    TYPE trobj_name,
             verdict TYPE string,
           END OF ty_object,
           ty_objects TYPE STANDARD TABLE OF ty_object WITH EMPTY KEY,
           BEGIN OF ty_preview,
             request                TYPE trkorr,
             source_system          TYPE sysysid,
             request_type           TYPE trfunction,
             owner                  TYPE tr_as4user,
             description            TYPE as4text,
             in_transport_directory TYPE abap_bool,
             already_imported       TYPE abap_bool,
             objects                TYPE ty_objects,
             key_count              TYPE i,
             verdict                TYPE string,
             reasons                TYPE string_table,
           END OF ty_preview,
           BEGIN OF ty_options,
             overwrite_originals      TYPE abap_bool,
             overwrite_repairs        TYPE abap_bool,
             ignore_transport_type    TYPE abap_bool,
             ignore_table_type        TYPE abap_bool,
             ignore_component_version TYPE abap_bool,
             import_again             TYPE abap_bool,
           END OF ty_options,
           BEGIN OF ty_import_request,
             request             TYPE trkorr,
             target_request      TYPE trkorr,
             target_request_type TYPE trfunction,
             target_text         TYPE as4text,
             target_system       TYPE tr_target,
             options             TYPE ty_options,
           END OF ty_import_request,
           BEGIN OF ty_step,
             step        TYPE string,
             return_code TYPE i,
             text        TYPE string,
           END OF ty_step,
           ty_steps TYPE STANDARD TABLE OF ty_step WITH EMPTY KEY,
           BEGIN OF ty_import_result,
             request            TYPE trkorr,
             outcome            TYPE string,
             return_code        TYPE i,
             steps              TYPE ty_steps,
             messages           TYPE string_table,
             target_request     TYPE trkorr,
             registered_objects TYPE i,
             registered_keys    TYPE i,
           END OF ty_import_result,
           ty_namespaces TYPE STANDARD TABLE OF namespace WITH EMPTY KEY.

    CONSTANTS c_local_package TYPE devclass VALUE '$ZNOVA'.
    CONSTANTS c_handler_class TYPE seoclsname VALUE 'ZCL_NOVA_RETROFIT_HTTP'.
    "! SID of the ECC source system. VERIFY LIVE: set it; while it is VERIFY every call is refused.
    CONSTANTS c_source_system TYPE sysysid VALUE 'VERIFY'.
    "! Set to abap_true only after every live check of docs_page/nova-retrofit.md passed.
    CONSTANTS c_live_qualified TYPE abap_bool VALUE abap_false.
    CONSTANTS c_max_objects TYPE i VALUE 5000.

    DATA mv_service_package TYPE devclass READ-ONLY.

    METHODS constructor.
    METHODS check_environment RETURNING VALUE(rv_reason) TYPE string.
    METHODS preview IMPORTING iv_request TYPE trkorr RETURNING VALUE(rs_preview) TYPE ty_preview.
    METHODS import IMPORTING is_request TYPE ty_import_request RETURNING VALUE(rs_result) TYPE ty_import_result.

    "! Same rule as classifyObject in src/extensions/nova-retrofit/contract.ts.
    CLASS-METHODS classify
      IMPORTING iv_pgmid          TYPE pgmid
                iv_type           TYPE trobjtype
                iv_name           TYPE trobj_name
                iv_request_type   TYPE trfunction
                it_namespaces     TYPE ty_namespaces
      RETURNING VALUE(rv_verdict) TYPE string.
    CLASS-METHODS is_request_number IMPORTING iv_value TYPE csequence RETURNING VALUE(rv_ok) TYPE abap_bool.
    "! Same list as SENSITIVE_TABLE in contract.ts: contents of these tables are never imported.
    CLASS-METHODS is_sensitive_table IMPORTING iv_table TYPE csequence RETURNING VALUE(rv_sensitive) TYPE abap_bool.

  PRIVATE SECTION.
    DATA mt_e071 TYPE STANDARD TABLE OF e071 WITH EMPTY KEY.
    DATA mt_e071k TYPE STANDARD TABLE OF e071k WITH EMPTY KEY.
    METHODS customer_namespaces RETURNING VALUE(rt_namespaces) TYPE ty_namespaces.
    METHODS read_steps IMPORTING iv_request TYPE trkorr RETURNING VALUE(rt_steps) TYPE ty_steps.
    METHODS check_target IMPORTING is_request TYPE ty_import_request RETURNING VALUE(rv_reason) TYPE string.
    METHODS register
      IMPORTING is_request TYPE ty_import_request
      CHANGING  cs_result  TYPE ty_import_result.
ENDCLASS.


CLASS zcl_nova_retrofit IMPLEMENTATION.

  METHOD constructor.
    SELECT SINGLE devclass FROM tadir INTO @mv_service_package
      WHERE pgmid = 'R3TR' AND object = 'CLAS' AND obj_name = @c_handler_class.
  ENDMETHOD.

  METHOD check_environment.
    IF mv_service_package <> c_local_package.
      rv_reason = |service class is in package { mv_service_package }, not in { c_local_package }|.
      RETURN.
    ENDIF.
    IF c_source_system = 'VERIFY'.
      rv_reason = `c_source_system is not set (live checks pending)`.
      RETURN.
    ENDIF.
    IF sy-sysid = c_source_system.
      rv_reason = `this is the source system: the retrofit service never runs there`.
      RETURN.
    ENDIF.
    " Development clients only (role C = customizing). VERIFY LIVE: the customer's client roles.
    SELECT SINGLE cccategory FROM t000 INTO @DATA(lv_role) WHERE mandt = @sy-mandt.
    IF lv_role <> 'C'.
      rv_reason = `client role is not C (development/customizing)`.
    ENDIF.
  ENDMETHOD.

  METHOD is_request_number.
    rv_ok = boolc( strlen( iv_value ) = 10 AND matches( val = iv_value regex = `[A-Z][A-Z0-9]{2}K[0-9]{6}` ) ).
  ENDMETHOD.

  METHOD classify.
    DATA lv_owner TYPE string.
    IF iv_type = 'NOTE' OR iv_type = 'CINS'.
      rv_verdict = `sap_note`.
      RETURN.
    ENDIF.
    IF iv_pgmid <> 'R3TR' AND iv_pgmid <> 'LIMU' AND iv_pgmid <> 'R3OB'.
      rv_verdict = `unsupported`.
      RETURN.
    ENDIF.
    IF iv_pgmid = 'LIMU'.
      lv_owner = iv_name(30).
    ELSE.
      lv_owner = iv_name.
    ENDIF.
    lv_owner = to_upper( condense( lv_owner ) ).
    SPLIT lv_owner AT space INTO lv_owner DATA(lv_rest) ##NEEDED.
    IF iv_type = 'TABU' OR iv_type = 'TDAT' OR iv_type = 'VDAT' OR iv_type = 'CDAT'.
      IF is_sensitive_table( lv_owner ) = abap_true.
        rv_verdict = `sensitive_table`.
        RETURN.
      ENDIF.
      IF iv_request_type = 'W'.
        rv_verdict = `allowed`.
        RETURN.
      ENDIF.
    ENDIF.
    " Function-group main programs/includes and module pools of customer objects.
    IF lv_owner CP 'SAPLZ*' OR lv_owner CP 'SAPLY*' OR lv_owner CP 'SAPMZ*' OR lv_owner CP 'SAPMY*'.
      lv_owner = lv_owner+4.
    ELSEIF lv_owner CP 'LZ*' OR lv_owner CP 'LY*'.
      lv_owner = lv_owner+1.
    ENDIF.
    IF lv_owner CP 'Z*' OR lv_owner CP 'Y*'.
      rv_verdict = `allowed`.
      RETURN.
    ENDIF.
    LOOP AT it_namespaces INTO DATA(lv_namespace).
      IF lv_owner CP |{ lv_namespace }*|.
        rv_verdict = `allowed`.
        RETURN.
      ENDIF.
    ENDLOOP.
    rv_verdict = `sap_object`.
  ENDMETHOD.

  METHOD is_sensitive_table.
    DATA(lv_table) = to_upper( iv_table ).
    rv_sensitive = boolc( lv_table CP 'USR*' OR lv_table CP 'UST*' OR lv_table CP 'USH*' OR lv_table CP 'USL*'
                       OR lv_table CP 'AGR_*' OR lv_table CP 'PRGN*' OR lv_table CP 'RFC*' OR lv_table CP 'TMS*'
                       OR lv_table CP 'E07*' OR lv_table CP 'SSF*' OR lv_table CP 'STRUST*'
                       OR lv_table = 'T000' OR lv_table = 'TPALOG' OR lv_table = 'TVARVC' ).
  ENDMETHOD.

  METHOD customer_namespaces.
    " Namespaces this system may develop in (producer role). VERIFY LIVE: TRNSPACE-ROLE semantics.
    SELECT namespace FROM trnspace INTO TABLE @rt_namespaces WHERE role = 'P'.
  ENDMETHOD.

  METHOD preview.
    DATA lt_infos TYPE trwbo_requests.
    DATA lv_imported TYPE trkorr.

    rs_preview-request = iv_request.
    rs_preview-source_system = iv_request(3).
    rs_preview-verdict = `refused`.
    CLEAR: mt_e071, mt_e071k.

    IF is_request_number( iv_request ) = abap_false OR iv_request(3) <> c_source_system.
      APPEND |request { iv_request } is not a request of { c_source_system }| TO rs_preview-reasons.
      RETURN.
    ENDIF.

    " Header, objects and keys from the cofile/data file in the transport directory, without
    " importing anything. VERIFY LIVE: function module, parameters and the type TRWBO_REQUESTS.
    CALL FUNCTION 'TMS_MGR_READ_TRANSPORT_REQUEST'
      EXPORTING
        iv_request                 = iv_request
        iv_target_system           = sy-sysid
        iv_read_objs_keys          = abap_true
      IMPORTING
        et_request_infos           = lt_infos
      EXCEPTIONS
        read_config_failed         = 1
        table_of_requests_is_empty = 2
        OTHERS                     = 3.
    IF sy-subrc <> 0 OR lt_infos IS INITIAL.
      APPEND `request not found in the transport directory (released? same transport domain?)` TO rs_preview-reasons.
      RETURN.
    ENDIF.
    DATA(ls_info) = lt_infos[ 1 ].
    rs_preview-in_transport_directory = abap_true.
    rs_preview-request_type = ls_info-h-trfunction.
    rs_preview-owner = ls_info-h-as4user.
    rs_preview-description = ls_info-h-as4text.
    mt_e071 = ls_info-objects.
    mt_e071k = ls_info-keys.
    rs_preview-key_count = lines( mt_e071k ).

    SELECT SINGLE trkorr FROM tpalog INTO @lv_imported
      WHERE trkorr = @iv_request AND tarsystem = @sy-sysid.
    rs_preview-already_imported = boolc( sy-subrc = 0 ).

    IF rs_preview-request_type <> 'K' AND rs_preview-request_type <> 'W' AND rs_preview-request_type <> 'T'.
      APPEND |request type { rs_preview-request_type } is not K, W or T| TO rs_preview-reasons.
    ENDIF.
    IF lines( mt_e071 ) > c_max_objects.
      APPEND |more than { c_max_objects } objects: retrofit by a person| TO rs_preview-reasons.
      RETURN.
    ENDIF.

    DATA(lt_namespaces) = customer_namespaces( ).
    LOOP AT mt_e071 INTO DATA(ls_e071) WHERE pgmid <> 'CORR'.
      DATA(lv_verdict) = classify( iv_pgmid = ls_e071-pgmid iv_type = ls_e071-object iv_name = ls_e071-obj_name
                                   iv_request_type = rs_preview-request_type it_namespaces = lt_namespaces ).
      APPEND VALUE #( pgmid = ls_e071-pgmid type = ls_e071-object name = ls_e071-obj_name verdict = lv_verdict )
        TO rs_preview-objects.
      IF lv_verdict <> `allowed`.
        APPEND |{ ls_e071-pgmid } { ls_e071-object } { ls_e071-obj_name }: { lv_verdict }| TO rs_preview-reasons.
      ENDIF.
    ENDLOOP.
    LOOP AT mt_e071k INTO DATA(ls_key).
      IF is_sensitive_table( ls_key-objname ) = abap_true OR is_sensitive_table( ls_key-mastername ) = abap_true.
        APPEND |key entry for { ls_key-objname } ({ ls_key-mastername }): sensitive_table| TO rs_preview-reasons.
        EXIT.
      ENDIF.
    ENDLOOP.
    IF rs_preview-objects IS INITIAL.
      APPEND `the request lists no objects` TO rs_preview-reasons.
    ENDIF.
    IF rs_preview-reasons IS INITIAL.
      rs_preview-verdict = `importable`.
    ENDIF.
  ENDMETHOD.

  METHOD import.
    DATA lv_rc TYPE stpa-retcode.
    DATA ls_exception TYPE stmscalert.

    rs_result-request = is_request-request.
    rs_result-outcome = `refused`.
    IF c_live_qualified = abap_false.
      APPEND `import is off until the live checks passed (c_live_qualified)` TO rs_result-messages.
      RETURN.
    ENDIF.
    " The caller needs the TMS import authorization; checked here before anything is changed.
    AUTHORITY-CHECK OBJECT 'S_CTS_ADMI' ID 'CTS_ADMFCT' FIELD 'IMPS'.
    IF sy-subrc <> 0.
      APPEND `missing authorization S_CTS_ADMI CTS_ADMFCT=IMPS (single import)` TO rs_result-messages.
      RETURN.
    ENDIF.

    DATA(ls_preview) = preview( is_request-request ).
    IF ls_preview-verdict <> `importable`.
      APPEND LINES OF ls_preview-reasons TO rs_result-messages.
      RETURN.
    ENDIF.
    IF ls_preview-already_imported = abap_true AND is_request-options-import_again = abap_false.
      APPEND `already imported into this system; pass importAgain only after a person decided so` TO rs_result-messages.
      RETURN.
    ENDIF.

    " The target is checked BEFORE the import, which cannot be undone.
    DATA(lv_target_reason) = check_target( is_request ).
    IF lv_target_reason IS NOT INITIAL.
      APPEND lv_target_reason TO rs_result-messages.
      RETURN.
    ENDIF.

    " 1. Add to the import buffer of this system. VERIFY LIVE: parameters and exporting types.
    CALL FUNCTION 'TMS_MGR_FORWARD_TR_REQUEST'
      EXPORTING
        iv_request      = is_request-request
        iv_target       = sy-sysid
        iv_import_again = is_request-options-import_again
        iv_monitor      = abap_true
      IMPORTING
        ev_tp_ret_code  = lv_rc
        es_exception    = ls_exception
      EXCEPTIONS
        OTHERS          = 1.
    IF sy-subrc <> 0 OR lv_rc > 4.
      rs_result-outcome = `import_failed`.
      rs_result-return_code = lv_rc.
      APPEND |add to buffer failed: { ls_exception-text }| TO rs_result-messages.
      RETURN.
    ENDIF.

    " 2. Import into this client with the caller's unconditional modes. VERIFY LIVE: parameters.
    CLEAR: lv_rc, ls_exception.
    CALL FUNCTION 'TMS_MGR_IMPORT_TR_REQUEST'
      EXPORTING
        iv_system              = sy-sysid
        iv_request             = is_request-request
        iv_client              = sy-mandt
        iv_ignore_originality  = is_request-options-overwrite_originals
        iv_ignore_repairs      = is_request-options-overwrite_repairs
        iv_ignore_transtype    = is_request-options-ignore_transport_type
        iv_ignore_tabletype    = is_request-options-ignore_table_type
        iv_ignore_cvers        = is_request-options-ignore_component_version
        iv_import_again        = is_request-options-import_again
        iv_monitor             = abap_true
      IMPORTING
        ev_tp_ret_code         = lv_rc
        es_exception           = ls_exception
      EXCEPTIONS
        read_config_failed     = 1
        table_of_requests_is_empty = 2
        OTHERS                 = 3.
    " Keep the import's own result: read_steps overwrites sy-subrc.
    DATA(lv_import_subrc) = sy-subrc.
    rs_result-return_code = lv_rc.
    rs_result-steps = read_steps( is_request-request ).
    IF lv_import_subrc <> 0 OR lv_rc > 4.
      rs_result-outcome = `import_failed`.
      APPEND |import failed (tp return code { lv_rc }): { ls_exception-text }| TO rs_result-messages.
      RETURN.
    ENDIF.

    " 3. Record the imported objects in the target request so they follow the project's route.
    rs_result-outcome = `imported_not_registered`.
    register( EXPORTING is_request = is_request CHANGING cs_result = rs_result ).
  ENDMETHOD.

  METHOD read_steps.
    DATA ls_cofile TYPE ctslg_cofile.
    " Import steps and return codes for this system from the cofile. VERIFY LIVE: type CTSLG_COFILE.
    CALL FUNCTION 'TR_READ_GLOBAL_INFO_OF_REQUEST'
      EXPORTING
        iv_trkorr = iv_request
      IMPORTING
        es_cofile = ls_cofile
      EXCEPTIONS
        OTHERS    = 1.
    IF sy-subrc <> 0.
      RETURN.
    ENDIF.
    LOOP AT ls_cofile-systems INTO DATA(ls_system) WHERE systemid = sy-sysid.
      LOOP AT ls_system-steps INTO DATA(ls_step).
        APPEND VALUE #( step = ls_step-stepid return_code = ls_step-rc ) TO rt_steps.
      ENDLOOP.
    ENDLOOP.
  ENDMETHOD.

  METHOD check_target.
    IF is_request-target_request IS NOT INITIAL.
      IF is_request-target_request(3) = c_source_system.
        rv_reason = `target request must belong to this system`.
        RETURN.
      ENDIF.
      SELECT SINGLE trkorr, trfunction, trstatus FROM e070 INTO @DATA(ls_target)
        WHERE trkorr = @is_request-target_request.
      IF sy-subrc <> 0 OR ( ls_target-trfunction <> 'K' AND ls_target-trfunction <> 'T' )
          OR ( ls_target-trstatus <> 'D' AND ls_target-trstatus <> 'L' ).
        rv_reason = `target request is not a modifiable K or T request of this system`.
        RETURN.
      ENDIF.
      IF ls_target-trfunction = 'K'.
        SELECT SINGLE trkorr FROM e070 INTO @DATA(lv_task) ##NEEDED
          WHERE strkorr = @ls_target-trkorr AND as4user = @sy-uname AND trstatus = 'D'.
        IF sy-subrc <> 0.
          rv_reason = `the caller has no modifiable task in the target request`.
        ENDIF.
      ENDIF.
      RETURN.
    ENDIF.
    IF is_request-target_request_type <> 'K' AND is_request-target_request_type <> 'T'.
      rv_reason = `targetRequestType must be K or T`.
    ELSEIF is_request-target_text IS INITIAL.
      rv_reason = `targetText is required for a new target request`.
    ELSEIF is_request-target_request_type = 'T' AND is_request-target_system IS INITIAL.
      rv_reason = `targetSystem is required for a new transport of copies`.
    ENDIF.
  ENDMETHOD.

  METHOD register.
    DATA ls_header TYPE trwbo_request_header.
    DATA lt_tasks TYPE trwbo_request_headers.
    DATA lv_append_to TYPE trkorr.
    DATA lt_e071 LIKE mt_e071.
    DATA lt_e071k LIKE mt_e071k.

    IF is_request-target_request IS NOT INITIAL.
      IF is_request-target_request(3) = c_source_system.
        APPEND `target request must belong to this system` TO cs_result-messages.
        RETURN.
      ENDIF.
      SELECT SINGLE trkorr, trfunction, trstatus FROM e070 INTO @DATA(ls_target)
        WHERE trkorr = @is_request-target_request.
      IF sy-subrc <> 0 OR ( ls_target-trfunction <> 'K' AND ls_target-trfunction <> 'T' )
          OR ( ls_target-trstatus <> 'D' AND ls_target-trstatus <> 'L' ).
        APPEND `target request is not a modifiable K or T request of this system` TO cs_result-messages.
        RETURN.
      ENDIF.
      lv_append_to = ls_target-trkorr.
      IF ls_target-trfunction = 'K'.
        " Objects go to a modifiable task of the caller.
        SELECT SINGLE trkorr FROM e070 INTO @lv_append_to
          WHERE strkorr = @ls_target-trkorr AND as4user = @sy-uname AND trstatus = 'D'.
        IF sy-subrc <> 0.
          APPEND `the caller has no modifiable task in the target request` TO cs_result-messages.
          RETURN.
        ENDIF.
      ENDIF.
      cs_result-target_request = ls_target-trkorr.
    ELSE.
      IF is_request-target_request_type <> 'K' AND is_request-target_request_type <> 'T'.
        APPEND `targetRequestType must be K or T` TO cs_result-messages.
        RETURN.
      ENDIF.
      " VERIFY LIVE: parameters of TR_INSERT_REQUEST_WITH_TASKS for K (with task) and T (no task).
      CALL FUNCTION 'TR_INSERT_REQUEST_WITH_TASKS'
        EXPORTING
          iv_type           = is_request-target_request_type
          iv_text           = is_request-target_text
          iv_owner          = sy-uname
          iv_target         = is_request-target_system
          it_users          = VALUE scts_users( ( user = sy-uname type = 'S' ) )
        IMPORTING
          es_request_header = ls_header
          et_task_headers   = lt_tasks
        EXCEPTIONS
          insert_failed     = 1
          enqueue_failed    = 2
          OTHERS            = 3.
      IF sy-subrc <> 0 OR ls_header-trkorr IS INITIAL.
        APPEND `could not create the target request` TO cs_result-messages.
        RETURN.
      ENDIF.
      cs_result-target_request = ls_header-trkorr.
      lv_append_to = ls_header-trkorr.
      IF is_request-target_request_type = 'K' AND lt_tasks IS NOT INITIAL.
        lv_append_to = lt_tasks[ 1 ]-trkorr.
      ENDIF.
    ENDIF.

    LOOP AT mt_e071 INTO DATA(ls_e071) WHERE pgmid <> 'CORR'.
      ls_e071-trkorr = lv_append_to.
      APPEND ls_e071 TO lt_e071.
    ENDLOOP.
    LOOP AT mt_e071k INTO DATA(ls_e071k).
      ls_e071k-trkorr = lv_append_to.
      APPEND ls_e071k TO lt_e071k.
    ENDLOOP.

    " VERIFY LIVE: TR_APPEND_TO_COMM_OBJS_KEYS appends objects and keys to a request or task.
    CALL FUNCTION 'TR_APPEND_TO_COMM_OBJS_KEYS'
      EXPORTING
        wi_trkorr = lv_append_to
      TABLES
        wt_e071   = lt_e071
        wt_e071k  = lt_e071k
      EXCEPTIONS
        OTHERS    = 1.
    IF sy-subrc <> 0.
      " Drop partial E071/E071K rows; a request created above is rolled back too.
      ROLLBACK WORK.
      APPEND |objects imported but not recorded in { cs_result-target_request }; record them in SE09| TO cs_result-messages.
      CLEAR cs_result-target_request.
      RETURN.
    ENDIF.
    COMMIT WORK AND WAIT.
    cs_result-outcome = `imported`.
    cs_result-registered_objects = lines( lt_e071 ).
    cs_result-registered_keys = lines( lt_e071k ).
  ENDMETHOD.

ENDCLASS.
