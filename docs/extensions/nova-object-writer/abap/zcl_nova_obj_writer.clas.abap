"! Nova object service: WRITE logic for classic dynpros (DYNP) and GUI statuses (CUAD), contract 1
"! (ADR-0014 of the ARC-1 fork). DOCUMENTATION SAMPLE — ARC-1 never installs it. Install ONLY in the
"! S/4HANA development system (local package $ZNOVA), never on the ECC source.
"!
"! It writes into an EXISTING customer program or function group (never creates, renames or deletes a
"! program, screen or status), records the change on the given modifiable workbench request, writes
"! with the APIs abapGit uses (RPY_DYNPRO_INSERT, RS_CUA_INTERNAL_WRITE), activates only that
"! sub-object and reads it back.
"!
"! Each type is switched OFF (c_dynp_write_enabled / c_cuad_write_enabled) until Basis completed the
"! VERIFY LIVE checks below on this release; the extension has its own switch too.
CLASS zcl_nova_obj_writer DEFINITION PUBLIC CREATE PUBLIC.
  PUBLIC SECTION.
    CONSTANTS c_dynp_write_enabled TYPE abap_bool VALUE abap_false.
    CONSTANTS c_cuad_write_enabled TYPE abap_bool VALUE abap_false.
    "! Largest accepted request body (bytes).
    CONSTANTS c_max_body TYPE i VALUE 4194304.

    TYPES: BEGIN OF ty_result,
             outcome   TYPE string,
             transport TYPE trkorr,
             activated TYPE abap_bool,
             messages  TYPE string_table,
             object    TYPE string,
           END OF ty_result.

    METHODS constructor
      IMPORTING io_reader TYPE REF TO zcl_nova_obj_reader.
    METHODS write_dynpro
      IMPORTING iv_body          TYPE xstring
      RETURNING VALUE(rs_result) TYPE ty_result.
    METHODS write_cua
      IMPORTING iv_body          TYPE xstring
      RETURNING VALUE(rs_result) TYPE ty_result.
  PRIVATE SECTION.
    DATA mo_reader TYPE REF TO zcl_nova_obj_reader.
    METHODS check_transport
      IMPORTING iv_transport     TYPE trkorr
      RETURNING VALUE(rv_reason) TYPE string.
    METHODS record_on_transport
      IMPORTING is_parent        TYPE zcl_nova_obj_reader=>ty_parent
                iv_object_class  TYPE csequence
                iv_object        TYPE csequence
                iv_transport     TYPE trkorr
      RETURNING VALUE(rv_reason) TYPE string.
    METHODS activate
      IMPORTING iv_type             TYPE trobjtype
                iv_name             TYPE csequence
      RETURNING VALUE(rv_activated) TYPE abap_bool.
    METHODS refused
      IMPORTING iv_reason        TYPE string
      RETURNING VALUE(rs_result) TYPE ty_result.
ENDCLASS.


CLASS zcl_nova_obj_writer IMPLEMENTATION.

  METHOD constructor.
    mo_reader = io_reader.
  ENDMETHOD.

  METHOD refused.
    rs_result-outcome = `refused`.
    APPEND iv_reason TO rs_result-messages.
  ENDMETHOD.

  METHOD check_transport.
    " Mandatory, modifiable workbench request (K). Tasks and customizing requests are refused.
    SELECT SINGLE trfunction, trstatus FROM e070 INTO (@DATA(lv_function), @DATA(lv_status))
      WHERE trkorr = @iv_transport.
    IF sy-subrc <> 0.
      rv_reason = |transport { iv_transport } does not exist|.
    ELSEIF lv_function <> 'K'.
      rv_reason = |{ iv_transport } is not a workbench request|.
    ELSEIF lv_status <> 'D'.
      rv_reason = |{ iv_transport } is not modifiable|.
    ENDIF.
  ENDMETHOD.

  METHOD record_on_transport.
    " VERIFY LIVE: object classes 'DYNP' (object = program + screen) and 'CUAD' (object = program),
    " no dialog with suppress_dialog, entry LIMU DYNP / LIMU CUAD lands on the given request, and the
    " global lock is set.
    CALL FUNCTION 'RS_CORR_INSERT'
      EXPORTING
        object              = iv_object
        object_class        = iv_object_class
        mode                = 'INSERT'
        global_lock         = abap_true
        devclass            = is_parent-devclass
        korrnum             = iv_transport
        master_language     = is_parent-language
        suppress_dialog     = abap_true
      EXCEPTIONS
        cancelled           = 1
        permission_failure  = 2
        unknown_objectclass = 3
        OTHERS              = 4.
    IF sy-subrc <> 0.
      rv_reason = |cannot record { iv_object_class } { iv_object } on { iv_transport } (sy-subrc { sy-subrc })|.
    ENDIF.
  ENDMETHOD.

  METHOD activate.
    " VERIFY LIVE: activates exactly this inactive sub-object (DYNP or CUAD) without a popup.
    DATA lt_objects TYPE STANDARD TABLE OF dwinactiv WITH DEFAULT KEY.
    CALL FUNCTION 'RS_INSERT_INTO_WORKING_AREA'
      EXPORTING
        object   = iv_type
        obj_name = iv_name
      EXCEPTIONS
        wrong_object_name = 1
        OTHERS            = 2.
    IF sy-subrc <> 0.
      rv_activated = abap_false.
      RETURN.
    ENDIF.
    APPEND VALUE #( object = iv_type obj_name = iv_name ) TO lt_objects.
    CALL FUNCTION 'RS_WORKING_OBJECTS_ACTIVATE'
      EXPORTING
        activate_ddic_objects  = abap_false
        with_popup             = abap_false
      TABLES
        objects                = lt_objects
      EXCEPTIONS
        excecution_error       = 1
        cancelled              = 2
        insert_into_corr_error = 3
        OTHERS                 = 4.
    rv_activated = xsdbool( sy-subrc = 0 ).
  ENDMETHOD.

  METHOD write_dynpro.
    CONSTANTS lc_force_off TYPE c LENGTH 1 VALUE '/'.
    DATA ls_dynpro TYPE zcl_nova_obj_reader=>ty_dynpro.
    DATA lv_program TYPE progname.
    DATA lv_screen TYPE scradnum.
    DATA lv_transport TYPE trkorr.

    IF c_dynp_write_enabled = abap_false.
      rs_result = refused( `DYNP writes are switched off in this service (live test pending)` ).
      RETURN.
    ENDIF.
    IF xstrlen( iv_body ) > c_max_body.
      rs_result = refused( `request too large` ).
      RETURN.
    ENDIF.
    " Strict parse: unknown members or wrong types raise and are refused.
    TRY.
        CALL TRANSFORMATION id SOURCE XML iv_body
          RESULT program = lv_program screen = lv_screen transport = lv_transport data = ls_dynpro.
      CATCH cx_transformation_error INTO DATA(lx_parse).
        rs_result = refused( |invalid request: { lx_parse->get_text( ) }| ).
        RETURN.
    ENDTRY.

    DATA(lv_reason) = mo_reader->resolve_parent( EXPORTING iv_program  = lv_program
                                                           iv_activity = '02'
                                                 IMPORTING es_parent   = DATA(ls_parent) ).
    IF lv_reason IS INITIAL AND ls_parent-devclass(1) = '$'.
      lv_reason = `the program is in a local package; writes need a transportable package`.
    ENDIF.
    IF lv_reason IS INITIAL.
      lv_reason = check_transport( lv_transport ).
    ENDIF.
    IF lv_reason IS INITIAL AND ( ls_dynpro-header-program <> ls_parent-program
                                  OR ls_dynpro-header-screen <> lv_screen OR lv_screen IS INITIAL ).
      lv_reason = `HEADER program/screen differ from the request`.
    ENDIF.
    IF lv_reason IS INITIAL AND ( ls_dynpro-header-type = 'S' OR ls_dynpro-header-type = 'W'
                                  OR ls_dynpro-header-type = 'J' ).
      lv_reason = `generated selection screens are never written`.
    ENDIF.
    IF lv_reason IS NOT INITIAL.
      rs_result = refused( lv_reason ).
      RETURN.
    ENDIF.

    DATA(lv_name) = CONV sobj_name( |{ ls_parent-program WIDTH = 40 }{ lv_screen }| ).
    lv_reason = record_on_transport( is_parent = ls_parent iv_object_class = 'DYNP'
                                     iv_object = lv_name iv_transport = lv_transport ).
    IF lv_reason IS NOT INITIAL.
      rs_result = refused( lv_reason ).
      RETURN.
    ENDIF.

    " Same field corrections abapGit applies before RPY_DYNPRO_INSERT (#2747, parameter ids).
    LOOP AT ls_dynpro-fields ASSIGNING FIELD-SYMBOL(<ls_field>).
      IF <ls_field>-param_id IS NOT INITIAL AND <ls_field>-from_dict = abap_true.
        IF <ls_field>-set_param IS INITIAL.
          <ls_field>-set_param = lc_force_off.
        ENDIF.
        IF <ls_field>-get_param IS INITIAL.
          <ls_field>-get_param = lc_force_off.
        ENDIF.
      ENDIF.
      IF <ls_field>-type = 'CHECK' AND <ls_field>-from_dict = abap_true
          AND <ls_field>-text IS INITIAL AND <ls_field>-modific IS INITIAL.
        <ls_field>-modific = 'X'.
      ENDIF.
      IF <ls_field>-foreignkey IS INITIAL.
        <ls_field>-foreignkey = lc_force_off.
      ENDIF.
    ENDLOOP.

    " VERIFY LIVE: overwrites an existing screen (suppress_exist_checks) as an inactive version.
    CALL FUNCTION 'RPY_DYNPRO_INSERT'
      EXPORTING
        header                 = ls_dynpro-header
        suppress_exist_checks  = abap_true
        suppress_generate      = ls_dynpro-header-no_execute
      TABLES
        containers             = ls_dynpro-containers
        fields_to_containers   = ls_dynpro-fields
        flow_logic             = ls_dynpro-flow_logic
      EXCEPTIONS
        cancelled              = 1
        already_exists         = 2
        program_not_exists     = 3
        not_executed           = 4
        missing_required_field = 5
        illegal_field_value    = 6
        field_not_allowed      = 7
        not_generated          = 8
        illegal_field_position = 9
        OTHERS                 = 10.
    IF sy-subrc <> 0 AND sy-subrc <> 2.
      ROLLBACK WORK.
      rs_result-outcome = `failed`.
      APPEND |RPY_DYNPRO_INSERT failed (sy-subrc { sy-subrc })| TO rs_result-messages.
      RETURN.
    ENDIF.

    rs_result-activated = activate( iv_type = 'DYNP' iv_name = lv_name ).
    COMMIT WORK AND WAIT.
    rs_result-outcome = `written`.
    rs_result-transport = lv_transport.
    rs_result-object = mo_reader->read_dynpro( EXPORTING is_parent = ls_parent iv_screen = lv_screen
                                               IMPORTING ev_reason = lv_reason ).
    IF lv_reason IS NOT INITIAL.
      APPEND |read-back failed: { lv_reason }| TO rs_result-messages.
    ENDIF.
  ENDMETHOD.

  METHOD write_cua.
    DATA ls_cua TYPE zcl_nova_obj_reader=>ty_cua.
    DATA lv_program TYPE progname.
    DATA lv_transport TYPE trkorr.
    DATA ls_tr_key TYPE trkey.

    IF c_cuad_write_enabled = abap_false.
      rs_result = refused( `CUAD writes are switched off in this service (live test pending)` ).
      RETURN.
    ENDIF.
    IF xstrlen( iv_body ) > c_max_body.
      rs_result = refused( `request too large` ).
      RETURN.
    ENDIF.
    TRY.
        CALL TRANSFORMATION id SOURCE XML iv_body
          RESULT program = lv_program transport = lv_transport data = ls_cua.
      CATCH cx_transformation_error INTO DATA(lx_parse).
        rs_result = refused( |invalid request: { lx_parse->get_text( ) }| ).
        RETURN.
    ENDTRY.

    DATA(lv_reason) = mo_reader->resolve_parent( EXPORTING iv_program  = lv_program
                                                           iv_activity = '02'
                                                 IMPORTING es_parent   = DATA(ls_parent) ).
    IF lv_reason IS INITIAL AND ls_parent-devclass(1) = '$'.
      lv_reason = `the program is in a local package; writes need a transportable package`.
    ENDIF.
    IF lv_reason IS INITIAL.
      lv_reason = check_transport( lv_transport ).
    ENDIF.
    " RS_CUA_INTERNAL_WRITE replaces the whole CUA of the program: an empty set would delete it.
    IF lv_reason IS INITIAL AND ls_cua-sta IS INITIAL AND ls_cua-fun IS INITIAL AND ls_cua-tit IS INITIAL.
      lv_reason = `empty GUI status set refused (it would delete every status and title)`.
    ENDIF.
    IF lv_reason IS INITIAL.
      lv_reason = record_on_transport( is_parent = ls_parent iv_object_class = 'CUAD'
                                       iv_object = ls_parent-program iv_transport = lv_transport ).
    ENDIF.
    IF lv_reason IS NOT INITIAL.
      rs_result = refused( lv_reason ).
      RETURN.
    ENDIF.

    ls_tr_key-obj_type = ls_parent-kind.
    ls_tr_key-obj_name = ls_parent-name.
    ls_tr_key-sub_type = 'CUAD'.
    ls_tr_key-sub_name = ls_parent-program.
    ls_tr_key-devclass = ls_parent-devclass.

    " Same workaround abapGit applies for the checks introduced with SAP note 2159455.
    " VERIFY LIVE: still required/accepted on the S/4HANA release; writes an inactive version.
    sy-tcode = 'SE41' ##WRITE_OK.
    CALL FUNCTION 'RS_CUA_INTERNAL_WRITE'
      EXPORTING
        program   = ls_parent-program
        language  = ls_parent-language
        tr_key    = ls_tr_key
        adm       = ls_cua-adm
        state     = 'I'
      TABLES
        sta       = ls_cua-sta
        fun       = ls_cua-fun
        men       = ls_cua-men
        mtx       = ls_cua-mtx
        act       = ls_cua-act
        but       = ls_cua-but
        pfk       = ls_cua-pfk
        set       = ls_cua-set
        doc       = ls_cua-doc
        tit       = ls_cua-tit
        biv       = ls_cua-biv
      EXCEPTIONS
        not_found = 1
        OTHERS    = 2.
    IF sy-subrc <> 0.
      ROLLBACK WORK.
      rs_result-outcome = `failed`.
      APPEND |RS_CUA_INTERNAL_WRITE failed (sy-subrc { sy-subrc })| TO rs_result-messages.
      RETURN.
    ENDIF.

    rs_result-activated = activate( iv_type = 'CUAD' iv_name = ls_parent-program ).
    COMMIT WORK AND WAIT.
    rs_result-outcome = `written`.
    rs_result-transport = lv_transport.
    rs_result-object = mo_reader->read_cua( EXPORTING is_parent = ls_parent IMPORTING ev_reason = lv_reason ).
    IF lv_reason IS NOT INITIAL.
      APPEND |read-back failed: { lv_reason }| TO rs_result-messages.
    ENDIF.
  ENDMETHOD.

ENDCLASS.
