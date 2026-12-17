"! Nova object-writer service: HTTP handler (ADR-0014 of the ARC-1 fork), contract version 1.
"! DOCUMENTATION SAMPLE — ARC-1 never installs it. Basis creates it in the local package $ZNOVA of
"! the S/4HANA development system and attaches it to one HTTP node (SICF), see
"! docs_page/nova-object-writer.md.
"!
"!   POST <node>/transaction   body: one transaction definition (contract v1 keys only)
"!   POST <node>/view          body: one view definition (contract v1 keys only)
"!
"! Any other path, method or key is refused. The node's own authorization (S_ICF) and the user's
"! S_DEVELOP authorization still apply.
CLASS zcl_nova_object_writer_http DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_http_extension.
    "! Keys a request may contain (top level and nested). Any other key refuses the request.
    CLASS-METHODS only_known_keys
      IMPORTING iv_body       TYPE string
                iv_allowed    TYPE string
      RETURNING VALUE(rv_ok)  TYPE abap_bool.
  PRIVATE SECTION.
    CONSTANTS c_service TYPE string VALUE `nova-object-writer`.
    CONSTANTS c_contract_version TYPE i VALUE 1.
    CONSTANTS c_max_body TYPE i VALUE 65536.
    CONSTANTS c_transaction_keys TYPE string
      VALUE `|kind|name|description|package|transport|guiSupport|html|java|windows|program|screen|reportVariant|parentTransaction|skipFirstScreen|parameters|field|value|transactionVariant|`.
    CONSTANTS c_view_keys TYPE string
      VALUE `|operation|kind|name|description|package|transport|maintenanceStatus|deliveryClass|baseTables|fields|table|field|key|joins|leftTable|leftField|rightTable|rightField|selections|operator|value|connector|`.
    METHODS reply
      IMPORTING io_server TYPE REF TO if_http_server
                iv_status TYPE i
                ir_data   TYPE REF TO data.
    METHODS refuse
      IMPORTING io_server TYPE REF TO if_http_server
                iv_status TYPE i
                iv_reason TYPE string.
ENDCLASS.


CLASS zcl_nova_object_writer_http IMPLEMENTATION.

  METHOD only_known_keys.
    rv_ok = abap_true.
    FIND ALL OCCURRENCES OF REGEX `"([A-Za-z]+)"\s*:` IN iv_body RESULTS DATA(lt_matches).
    LOOP AT lt_matches INTO DATA(ls_match).
      DATA(ls_sub) = ls_match-submatches[ 1 ].
      DATA(lv_key) = iv_body+ls_sub-offset(ls_sub-length).
      IF iv_allowed NS |\|{ lv_key }\||.
        rv_ok = abap_false.
        RETURN.
      ENDIF.
    ENDLOOP.
  ENDMETHOD.

  METHOD if_http_extension~handle_request.
    TYPES: BEGIN OF ty_answer,
             service          TYPE string,
             contract_version TYPE i,
             service_package  TYPE devclass,
             result           TYPE zcl_nova_object_writer=>ty_result,
           END OF ty_answer.
    DATA ls_tran TYPE zcl_nova_object_writer=>ty_transaction.
    DATA ls_view TYPE zcl_nova_object_writer=>ty_view.
    DATA ls_answer TYPE ty_answer.

    if_http_extension~flow_rc = if_http_extension=>co_flow_ok.
    DATA(lo_logic) = NEW zcl_nova_object_writer( ).
    DATA(lv_reason) = lo_logic->check_environment( ).
    IF lv_reason IS NOT INITIAL.
      refuse( io_server = server iv_status = 409 iv_reason = lv_reason ).
      RETURN.
    ENDIF.

    DATA(lv_method) = to_upper( server->request->get_header_field( '~request_method' ) ).
    DATA(lv_path) = to_lower( server->request->get_header_field( '~path_info' ) ).
    IF lv_method <> `POST`.
      refuse( io_server = server iv_status = 405 iv_reason = `POST only` ).
      RETURN.
    ENDIF.
    " CSRF barrier: a cross-site browser "simple" request can carry neither this content type nor a
    " custom header. The extension always sends both.
    IF to_lower( server->request->get_header_field( 'content-type' ) ) NS `application/json`
        OR server->request->get_header_field( 'x-nova-request-id' ) IS INITIAL.
      refuse( io_server = server iv_status = 415
              iv_reason = `expected Content-Type application/json and X-Nova-Request-Id` ).
      RETURN.
    ENDIF.
    DATA(lv_body) = server->request->get_cdata( ).
    IF strlen( lv_body ) > c_max_body.
      refuse( io_server = server iv_status = 413 iv_reason = `request too large` ).
      RETURN.
    ENDIF.

    ls_answer = VALUE #( service = c_service contract_version = c_contract_version
                         service_package = lo_logic->mv_service_package ).
    " VERIFY LIVE: /UI2/CL_JSON is present (SAP_UI) on the development system.
    CASE lv_path.
      WHEN `/transaction`.
        IF only_known_keys( iv_body = lv_body iv_allowed = c_transaction_keys ) = abap_false.
          refuse( io_server = server iv_status = 400 iv_reason = `unknown key in transaction request` ).
          RETURN.
        ENDIF.
        /ui2/cl_json=>deserialize( EXPORTING json = lv_body pretty_name = /ui2/cl_json=>pretty_mode-camel_case
                                   CHANGING data = ls_tran ).
        ls_answer-result = lo_logic->create_transaction( ls_tran ).
      WHEN `/view`.
        IF only_known_keys( iv_body = lv_body iv_allowed = c_view_keys ) = abap_false.
          refuse( io_server = server iv_status = 400 iv_reason = `unknown key in view request` ).
          RETURN.
        ENDIF.
        /ui2/cl_json=>deserialize( EXPORTING json = lv_body pretty_name = /ui2/cl_json=>pretty_mode-camel_case
                                   CHANGING data = ls_view ).
        IF ls_view-base_tables IS INITIAL OR ls_view-fields IS INITIAL.
          refuse( io_server = server iv_status = 400 iv_reason = `baseTables and fields are required` ).
          RETURN.
        ENDIF.
        ls_answer-result = lo_logic->write_view( ls_view ).
      WHEN OTHERS.
        refuse( io_server = server iv_status = 404 iv_reason = `unknown operation` ).
        RETURN.
    ENDCASE.
    reply( io_server = server iv_status = 200 ir_data = REF #( ls_answer ) ).
  ENDMETHOD.

  METHOD reply.
    DATA(lv_json) = /ui2/cl_json=>serialize( data        = ir_data
                                              pretty_name = /ui2/cl_json=>pretty_mode-camel_case
                                              compress    = abap_true ).
    io_server->response->set_status( code = iv_status reason = `` ).
    io_server->response->set_header_field( name = 'content-type' value = 'application/json; charset=utf-8' ).
    io_server->response->set_header_field( name = 'cache-control' value = 'no-store' ).
    io_server->response->set_cdata( lv_json ).
  ENDMETHOD.

  METHOD refuse.
    DATA(lv_json) = |\{"service":"{ c_service }","contractVersion":{ c_contract_version },"error":"| &&
                    escape( val = iv_reason format = cl_abap_format=>e_json_string ) && `"}`.
    io_server->response->set_status( code = iv_status reason = `` ).
    io_server->response->set_header_field( name = 'content-type' value = 'application/json; charset=utf-8' ).
    io_server->response->set_cdata( lv_json ).
  ENDMETHOD.

ENDCLASS.
