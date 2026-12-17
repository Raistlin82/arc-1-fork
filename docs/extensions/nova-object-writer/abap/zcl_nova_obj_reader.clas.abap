"! Nova object service: READ logic for classic dynpros (DYNP) and GUI statuses (CUAD), contract 1
"! (ADR-0014 of the ARC-1 fork). DOCUMENTATION SAMPLE — ARC-1 never installs it. Basis creates it in
"! the local package $ZNOVA (never transported) of the system it reads, see docs_page/nova-object-writer.md.
"!
"! Read only: it calls RS_SCREEN_LIST, RPY_DYNPRO_READ, RPY_DYNPRO_READ_NATIVE and RS_CUA_INTERNAL_FETCH
"! (the APIs abapGit uses to serialize the same objects) and writes nothing. Only customer programs and
"! function groups (Z, Y or a namespace this system owns), after AUTHORITY-CHECK S_DEVELOP ACTVT 03.
"!
"! LIVE CHECKS (marked VERIFY LIVE below) must pass on every release before the per-type switch of the
"! extension (NOVA_OBJECT_WRITER_READ_TYPES) is turned on.
CLASS zcl_nova_obj_reader DEFINITION PUBLIC CREATE PUBLIC.
  PUBLIC SECTION.
    "! Same components as abapGit's ty_dynpro (DYNPROS XML), without its native-layout part.
    TYPES: BEGIN OF ty_dynpro,
             header     TYPE rpy_dyhead,
             containers TYPE dycatt_tab,
             fields     TYPE dyfatc_tab,
             flow_logic TYPE swydyflow,
           END OF ty_dynpro.
    "! Same components as abapGit's ty_cua (CUA XML).
    TYPES: BEGIN OF ty_cua,
             adm TYPE rsmpe_adm,
             sta TYPE STANDARD TABLE OF rsmpe_stat WITH DEFAULT KEY,
             fun TYPE STANDARD TABLE OF rsmpe_funt WITH DEFAULT KEY,
             men TYPE STANDARD TABLE OF rsmpe_men WITH DEFAULT KEY,
             mtx TYPE STANDARD TABLE OF rsmpe_mnlt WITH DEFAULT KEY,
             act TYPE STANDARD TABLE OF rsmpe_act WITH DEFAULT KEY,
             but TYPE STANDARD TABLE OF rsmpe_but WITH DEFAULT KEY,
             pfk TYPE STANDARD TABLE OF rsmpe_pfk WITH DEFAULT KEY,
             set TYPE STANDARD TABLE OF rsmpe_staf WITH DEFAULT KEY,
             doc TYPE STANDARD TABLE OF rsmpe_atrt WITH DEFAULT KEY,
             tit TYPE STANDARD TABLE OF rsmpe_titt WITH DEFAULT KEY,
             biv TYPE STANDARD TABLE OF rsmpe_buts WITH DEFAULT KEY,
           END OF ty_cua.
    TYPES: BEGIN OF ty_parent,
             kind     TYPE trobjtype,
             name     TYPE sobj_name,
             program  TYPE progname,
             devclass TYPE devclass,
             language TYPE spras,
           END OF ty_parent.

    CONSTANTS c_service TYPE string VALUE `nova-object-writer`.
    CONSTANTS c_contract_version TYPE i VALUE 1.
    CONSTANTS c_local_package TYPE devclass VALUE '$ZNOVA'.
    "! Client roles (T000-CCCATEGORY) where the service may run: C = customizing/development.
    CONSTANTS c_allowed_client_roles TYPE string VALUE `C`.

    "! Package of the handler class as recorded in TADIR (filled by check_environment).
    DATA mv_service_package TYPE devclass READ-ONLY.

    METHODS check_environment
      IMPORTING iv_handler_class TYPE seoclsname
      RETURNING VALUE(rv_reason) TYPE string.
    "! Resolves a main program (customer namespace only) to its parent PROG/FUGR; empty reason = ok.
    METHODS resolve_parent
      IMPORTING iv_program       TYPE csequence
                iv_activity      TYPE activ_auth
      EXPORTING es_parent        TYPE ty_parent
      RETURNING VALUE(rv_reason) TYPE string.
    METHODS list_screens
      IMPORTING is_parent      TYPE ty_parent
      RETURNING VALUE(rv_json) TYPE string.
    METHODS read_dynpro
      IMPORTING is_parent      TYPE ty_parent
                iv_screen      TYPE scradnum
      EXPORTING ev_reason      TYPE string
      RETURNING VALUE(rv_json) TYPE string.
    METHODS read_cua
      IMPORTING is_parent      TYPE ty_parent
      EXPORTING ev_reason      TYPE string
      RETURNING VALUE(rv_json) TYPE string.
    "! asJSON of one data object, initial components suppressed: {"DATA":{...}}.
    CLASS-METHODS to_asjson
      IMPORTING ig_data        TYPE any
      RETURNING VALUE(rv_json) TYPE string.
    CLASS-METHODS json_string
      IMPORTING iv_value       TYPE csequence
      RETURNING VALUE(rv_json) TYPE string.
    CLASS-METHODS is_customer_name
      IMPORTING iv_name       TYPE csequence
      RETURNING VALUE(rv_ok)  TYPE abap_bool.
ENDCLASS.


CLASS zcl_nova_obj_reader IMPLEMENTATION.

  METHOD check_environment.
    SELECT SINGLE cccategory FROM t000 INTO @DATA(lv_role) WHERE mandt = @sy-mandt.
    IF sy-subrc <> 0 OR c_allowed_client_roles NS lv_role.
      rv_reason = |client { sy-mandt } is not a development client|.
      RETURN.
    ENDIF.
    SELECT SINGLE devclass FROM tadir INTO @mv_service_package
      WHERE pgmid = 'R3TR' AND object = 'CLAS' AND obj_name = @iv_handler_class.
    IF sy-subrc <> 0 OR mv_service_package <> c_local_package.
      rv_reason = |service class is not in the local package { c_local_package }|.
    ENDIF.
  ENDMETHOD.

  METHOD is_customer_name.
    rv_ok = abap_false.
    IF iv_name IS INITIAL.
      RETURN.
    ENDIF.
    IF iv_name(1) = 'Z' OR iv_name(1) = 'Y'.
      rv_ok = abap_true.
      RETURN.
    ENDIF.
    " /NAMESPACE/NAME: only a namespace this system owns (producer role) and may change.
    " VERIFY LIVE: TRNSPACE-ROLE 'P' and EDITFLAG 'X' for the customer's own namespaces.
    FIND REGEX '^(/[A-Z0-9_]{1,10}/)' IN iv_name SUBMATCHES DATA(lv_namespace).
    IF sy-subrc = 0.
      SELECT SINGLE @abap_true FROM trnspace INTO @rv_ok
        WHERE namespace = @lv_namespace AND role = 'P' AND editflag = 'X'.
    ENDIF.
  ENDMETHOD.

  METHOD resolve_parent.
    CLEAR es_parent.
    DATA(lv_program) = to_upper( condense( iv_program ) ).
    IF strlen( lv_program ) > 40.
      rv_reason = `program name too long`.
      RETURN.
    ENDIF.
    es_parent-program = lv_program.
    " Function group main program: [/NS/]SAPL<group>.
    FIND REGEX '^(/[A-Z0-9_]{1,10}/)?SAPL(.+)$' IN lv_program SUBMATCHES DATA(lv_ns) DATA(lv_group).
    IF sy-subrc = 0.
      es_parent-kind = 'FUGR'.
      es_parent-name = lv_ns && lv_group.
    ELSE.
      es_parent-kind = 'PROG'.
      es_parent-name = lv_program.
    ENDIF.
    IF is_customer_name( es_parent-name ) = abap_false.
      rv_reason = |{ es_parent-name } is not in a customer namespace|.
      RETURN.
    ENDIF.
    SELECT SINGLE devclass, masterlang, srcsystem FROM tadir
      INTO (@es_parent-devclass, @es_parent-language, @DATA(lv_srcsystem))
      WHERE pgmid = 'R3TR' AND object = @es_parent-kind AND obj_name = @es_parent-name.
    IF sy-subrc <> 0.
      rv_reason = |{ es_parent-kind } { es_parent-name } does not exist|.
      RETURN.
    ENDIF.
    IF lv_srcsystem = 'SAP'.
      rv_reason = |{ es_parent-kind } { es_parent-name } is an SAP original|.
      RETURN.
    ENDIF.
    AUTHORITY-CHECK OBJECT 'S_DEVELOP'
      ID 'DEVCLASS' FIELD es_parent-devclass
      ID 'OBJTYPE' FIELD es_parent-kind
      ID 'OBJNAME' FIELD es_parent-name
      ID 'P_GROUP' DUMMY
      ID 'ACTVT' FIELD iv_activity.
    IF sy-subrc <> 0.
      rv_reason = |no S_DEVELOP authorization (activity { iv_activity }) for { es_parent-kind } { es_parent-name }|.
    ENDIF.
  ENDMETHOD.

  METHOD list_screens.
    DATA lt_d020s TYPE STANDARD TABLE OF d020s WITH DEFAULT KEY.
    CALL FUNCTION 'RS_SCREEN_LIST'
      EXPORTING
        dynnr     = ''
        progname  = is_parent-program
      TABLES
        dynpros   = lt_d020s
      EXCEPTIONS
        not_found = 1
        OTHERS    = 2.
    IF sy-subrc = 2.
      CLEAR lt_d020s.
    ENDIF.
    SORT lt_d020s BY dnum.
    DATA(lv_list) = ``.
    LOOP AT lt_d020s INTO DATA(ls_d020s) WHERE dnum IS NOT INITIAL.
      SELECT SINGLE dtxt FROM d020t INTO @DATA(lv_text)
        WHERE prog = @is_parent-program AND dynr = @ls_d020s-dnum AND lang = @is_parent-language.
      IF sy-subrc <> 0.
        CLEAR lv_text.
      ENDIF.
      lv_list = lv_list && COND #( WHEN lv_list IS NOT INITIAL THEN `,` ) &&
                |\{"screen":{ json_string( ls_d020s-dnum ) },"type":{ json_string( ls_d020s-type ) },| &&
                |"description":{ json_string( lv_text ) }\}|.
    ENDLOOP.
    rv_json = |\{"program":{ json_string( is_parent-program ) },"screens":[{ lv_list }]\}|.
  ENDMETHOD.

  METHOD read_dynpro.
    DATA ls_dynpro TYPE ty_dynpro.
    DATA lt_fieldlist_int TYPE STANDARD TABLE OF d021s WITH DEFAULT KEY.
    DATA lt_texts TYPE STANDARD TABLE OF d021t WITH DEFAULT KEY.
    CLEAR ev_reason.

    SELECT SINGLE type FROM d020s INTO @DATA(lv_type)
      WHERE prog = @is_parent-program AND dnum = @iv_screen.
    IF sy-subrc <> 0.
      ev_reason = |screen { iv_screen } of { is_parent-program } does not exist|.
      RETURN.
    ENDIF.
    " Selection screens are generated from the ABAP source; they are never read or written here.
    IF lv_type = 'S' OR lv_type = 'W' OR lv_type = 'J'.
      ev_reason = |screen { iv_screen } is a generated selection screen|.
      RETURN.
    ENDIF.

    " VERIFY LIVE: reads the ACTIVE version (as abapGit serializes it).
    CALL FUNCTION 'RPY_DYNPRO_READ'
      EXPORTING
        progname             = is_parent-program
        dynnr                = iv_screen
      IMPORTING
        header               = ls_dynpro-header
      TABLES
        containers           = ls_dynpro-containers
        fields_to_containers = ls_dynpro-fields
        flow_logic           = ls_dynpro-flow_logic
      EXCEPTIONS
        cancelled            = 1
        not_found            = 2
        permission_error     = 3
        OTHERS               = 4.
    IF sy-subrc <> 0.
      ev_reason = |RPY_DYNPRO_READ failed (sy-subrc { sy-subrc })|.
      RETURN.
    ENDIF.

    CALL FUNCTION 'RPY_DYNPRO_READ_NATIVE'
      EXPORTING
        progname   = is_parent-program
        dynnr      = iv_screen
      TABLES
        fieldlist  = lt_fieldlist_int
        fieldtexts = lt_texts.
    " Layouts that only the internal field list can describe (e.g. splitters) are out of scope in
    " contract 1: abapGit stores them in a separate native part, which this service does not write.
    READ TABLE lt_fieldlist_int TRANSPORTING NO FIELDS WITH KEY fill = 'X'.
    IF sy-subrc = 0.
      ev_reason = `native screen layout (internal field list with FILL) is not supported in contract 1`.
      RETURN.
    ENDIF.

    " Same normalization as abapGit's serializer, so both produce the same data.
    SELECT SINGLE dtxt FROM d020t INTO @ls_dynpro-header-descript
      WHERE prog = @is_parent-program AND dynr = @iv_screen AND lang = @ls_dynpro-header-language.
    IF sy-subrc <> 0.
      CLEAR ls_dynpro-header-descript.
    ENDIF.
    LOOP AT ls_dynpro-fields ASSIGNING FIELD-SYMBOL(<ls_field>).
      IF <ls_field>-from_dict = abap_true AND <ls_field>-modific <> 'F' AND <ls_field>-modific <> 'X'.
        CLEAR <ls_field>-text.
      ENDIF.
    ENDLOOP.
    LOOP AT ls_dynpro-containers ASSIGNING FIELD-SYMBOL(<ls_container>).
      IF <ls_container>-c_resize_v = abap_false.
        CLEAR <ls_container>-c_line_min.
      ENDIF.
      IF <ls_container>-c_resize_h = abap_false.
        CLEAR <ls_container>-c_coln_min.
      ENDIF.
    ENDLOOP.

    rv_json = |\{"type":"DYNP","program":{ json_string( is_parent-program ) },| &&
              |"screen":{ json_string( iv_screen ) },"asjson":{ to_asjson( ls_dynpro ) }\}|.
  ENDMETHOD.

  METHOD read_cua.
    DATA ls_cua TYPE ty_cua.
    CLEAR ev_reason.
    CALL FUNCTION 'RS_CUA_INTERNAL_FETCH'
      EXPORTING
        program         = is_parent-program
        language        = is_parent-language
        state           = 'A'
      IMPORTING
        adm             = ls_cua-adm
      TABLES
        sta             = ls_cua-sta
        fun             = ls_cua-fun
        men             = ls_cua-men
        mtx             = ls_cua-mtx
        act             = ls_cua-act
        but             = ls_cua-but
        pfk             = ls_cua-pfk
        set             = ls_cua-set
        doc             = ls_cua-doc
        tit             = ls_cua-tit
        biv             = ls_cua-biv
      EXCEPTIONS
        not_found       = 1
        unknown_version = 2
        OTHERS          = 3.
    IF sy-subrc = 1.
      ev_reason = |{ is_parent-program } has no GUI status|.
      RETURN.
    ELSEIF sy-subrc <> 0.
      ev_reason = |RS_CUA_INTERNAL_FETCH failed (sy-subrc { sy-subrc })|.
      RETURN.
    ENDIF.
    rv_json = |\{"type":"CUAD","program":{ json_string( is_parent-program ) },| &&
              |"asjson":{ to_asjson( ls_cua ) }\}|.
  ENDMETHOD.

  METHOD to_asjson.
    DATA(lo_writer) = cl_sxml_string_writer=>create( type = if_sxml=>co_xt_json ).
    CALL TRANSFORMATION id OPTIONS initial_components = 'suppress'
      SOURCE data = ig_data
      RESULT XML lo_writer.
    rv_json = cl_abap_codepage=>convert_from( lo_writer->get_output( ) ).
  ENDMETHOD.

  METHOD json_string.
    rv_json = `"` && escape( val = condense( iv_value ) format = cl_abap_format=>e_json_string ) && `"`.
  ENDMETHOD.

ENDCLASS.
